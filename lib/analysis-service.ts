// Transport-agnostic business logic shared by the REST routes (lib/app.ts)
// and the MCP tools (lib/mcp/server.ts). Functions here never build HTTP
// responses: they return typed outcomes that each transport maps to its own
// format, so the REST contract stays exactly as the extensions expect.
// Each function owns validation of its domain input (file name sanitizing and
// extension check, package names, registries); adapters only handle
// transport-level checks (body size, JSON shape, schema).

import { alternativeLockedVersions } from "./alternative-lockfiles";
import {
	cargoLatestVersion,
	cargoLockedVersions,
	cargoLockTarget,
} from "./cargo";
import {
	ALLOWED_EXTENSIONS,
	MAX_PACKAGE_NAME_LENGTH,
	MAX_PACKAGES_PER_ANALYSIS,
	PACKAGE_NAME_PATTERNS,
	REGISTRY_WEB_URLS,
	VALID_REGISTRIES,
} from "./constants";
import { dockerTagVersion, normalizeDockerRepository } from "./docker";
import {
	compareGitHubActionTags,
	isGitHubActionsWorkflow,
	normalizeGitHubAction,
} from "./github-actions";
import {
	goVersionMatchesPath,
	publicGoModule,
	usableGoPath,
} from "./go-modules";
import { npmLockedVersions, npmLockTarget } from "./npm-lockfile";
import { nugetLatestVersion, validNugetRequirement } from "./nuget";
import { checkLockedPackages } from "./osv";
import { getPackage, getPackages } from "./package-services";
import { parseManifest } from "./parsers";
import {
	type LockfileInput,
	PACKAGE_STATUS,
	type PackageAnalysisResponse,
	type PackageInfo,
	type PackageLookupResult,
	type PackageManager,
} from "./types";
import {
	classifyRequirement,
	displayVersion,
	pipSpecifier,
} from "./version-utils";

// ---------------------------------------------------------------------------
// Input helpers
// ---------------------------------------------------------------------------

function sanitizeFileName(fileName: string): string {
	return Array.from(fileName)
		.filter((ch) => {
			const code = ch.codePointAt(0) ?? 0;
			if (code <= 0x1f || code === 0x7f) return false;
			if (ch === "/" || ch === "\\") return false;
			return true;
		})
		.join("")
		.trim();
}

function hasValidExtension(fileName: string): boolean {
	return (
		ALLOWED_EXTENSIONS.some((ext) => fileName.toLowerCase().endsWith(ext)) ||
		/^go\.mod$/i.test(fileName) ||
		/^dockerfile(?:[.-][\w.-]+)?$/i.test(fileName) ||
		/^[\w.-]+\.dockerfile$/i.test(fileName)
	);
}

function isValidPackageName(
	name: string,
	packageManager: PackageManager,
): boolean {
	return (
		name.length <= MAX_PACKAGE_NAME_LENGTH[packageManager] &&
		(packageManager === "go"
			? usableGoPath(name) && publicGoModule(name)
			: packageManager === "docker"
				? !!normalizeDockerRepository(name)
				: packageManager === "github-actions"
					? !!normalizeGitHubAction(name)
					: PACKAGE_NAME_PATTERNS[packageManager].test(name))
	);
}

// ---------------------------------------------------------------------------
// Manifest analysis
// ---------------------------------------------------------------------------

export type AnalyzeOutcome =
	| { kind: "ok"; result: PackageAnalysisResponse }
	| { kind: "invalid-file-type" }
	| { kind: "parse-error"; message: string }
	| { kind: "too-many-packages"; count: number; max: number };

/**
 * Parses a dependency manifest and checks every dependency against its
 * registry. Takes the raw, untrusted `fileName` (empty/absent is tolerated):
 * it is sanitized and its extension validated here, before any parsing or
 * registry fetch.
 */
export async function analyzeManifest(
	content: string,
	fileName?: string,
	signal?: AbortSignal,
	lockfile?: LockfileInput,
	checkVulnerabilities = false,
): Promise<AnalyzeOutcome> {
	const cleanFileName =
		fileName && !isGitHubActionsWorkflow(fileName)
			? sanitizeFileName(fileName)
			: fileName;
	// A name that sanitizes to "" is treated as absent: no extension check.
	if (cleanFileName && !hasValidExtension(cleanFileName)) {
		return { kind: "invalid-file-type" };
	}

	let packageData: ReturnType<typeof parseManifest>;
	try {
		packageData = parseManifest(content, cleanFileName);
	} catch (error) {
		return {
			kind: "parse-error",
			message: error instanceof Error ? error.message : "Unknown parse error",
		};
	}

	const { packageManager } = packageData;
	const cargo =
		packageData.packageManager === "cargo" ? packageData : undefined;
	const { allDependencies, declarations } =
		packageData.packageManager === "cargo" ||
		packageData.packageManager === "go" ||
		packageData.packageManager === "docker" ||
		packageData.packageManager === "nuget" ||
		packageData.packageManager === "github-actions"
			? { allDependencies: {}, declarations: packageData.dependencies }
			: {
					allDependencies: packageData.dependencies,
					declarations: Object.entries(packageData.dependencies).map(
						([name, requirement]) => ({ name, requirement }),
					),
				};

	if (declarations.length === 0) {
		return {
			kind: "ok",
			result: {
				packages: [],
				summary: {
					total: 0,
					upToDate: 0,
					outdated: 0,
					errors: 0,
					deprecated: 0,
					...(checkVulnerabilities && { vulnerable: 0 }),
				},
			},
		};
	}

	if (declarations.length > MAX_PACKAGES_PER_ANALYSIS) {
		return {
			kind: "too-many-packages",
			count: declarations.length,
			max: MAX_PACKAGES_PER_ANALYSIS,
		};
	}

	const isDirect = (requirement?: string) =>
		packageManager === "pip" && requirement === "url";
	const usesCurrentVersion =
		packageManager === "docker" || packageManager === "github-actions";
	const keyFor = (name: string, requirement?: string) =>
		usesCurrentVersion ? `${name}\0${requirement ?? ""}` : name;
	const candidates = new Map<
		string,
		{ name: string; manager: PackageManager; currentVersion?: string }
	>();
	for (const declaration of declarations) {
		const { name, requirement } = declaration;
		if (
			("error" in declaration && declaration.error) ||
			isDirect(requirement) ||
			!isValidPackageName(name, packageManager)
		)
			continue;
		candidates.set(keyFor(name, requirement), {
			name,
			manager: packageManager,
			...(usesCurrentVersion && { currentVersion: requirement }),
		});
	}
	const packagesToCheck = [...candidates.values()];
	const outcomes = await getPackages(packagesToCheck, { signal });
	const outcomeByName = new Map(
		[...candidates.keys()].map((key, i) => [key, outcomes[i]]),
	);
	const cargoLocks =
		cargo && lockfile?.fileName === "Cargo.lock"
			? cargoLockedVersions(lockfile.content, cargo)
			: undefined;
	const lockedVersions =
		!lockfile || lockfile.fileName === "Cargo.lock" || packageManager !== "npm"
			? {}
			: lockfile.fileName === "package-lock.json"
				? npmLockedVersions(lockfile.content, allDependencies)
				: alternativeLockedVersions(
						lockfile.fileName,
						lockfile.content,
						allDependencies,
						lockfile.importer,
					);

	const packages: PackageInfo[] = declarations.map((declaration) => {
		const packageName = declaration.name;
		const requirement = declaration.requirement ?? "unknown";
		const error = "error" in declaration ? declaration.error : undefined;
		const cargo = "dependencyKind" in declaration ? declaration : undefined;
		const outcome = error
			? undefined
			: outcomeByName.get(keyFor(packageName, declaration.requirement));
		const lockedVersion = cargo
			? cargoLocks?.get(cargo)
			: Object.hasOwn(lockedVersions, packageName)
				? lockedVersions[packageName]
				: undefined;
		// Only a validated specifier is returned: never a URL, marker or free text.
		const declaredRange =
			packageManager === "pip"
				? pipSpecifier(requirement)
				: packageManager === "cargo" ||
						packageManager === "go" ||
						packageManager === "nuget"
					? declaration.requirement
					: undefined;
		const identity = {
			name: packageName,
			...("alias" in declaration && { alias: declaration.alias }),
			...("indirect" in declaration && { indirect: declaration.indirect }),
			...(cargo && {
				dependencyKind: cargo.dependencyKind,
				target: cargo.target,
			}),
		};

		if (outcome?.kind !== "found") {
			return {
				...identity,
				currentVersion: isDirect(requirement)
					? requirement
					: displayVersion(packageManager, requirement),
				declaredRange,
				...(lockedVersion && { lockedVersion }),
				latestVersion: "unknown",
				status: PACKAGE_STATUS.ERROR,
				packageManager,
				error:
					error ??
					(isDirect(requirement)
						? "Direct URL dependencies are not supported"
						: !outcome
							? "Invalid package name"
							: outcome.kind === "not-found"
								? "Package not found"
								: outcome.message),
			};
		}
		const { info } = outcome;
		const latestVersion = cargo
			? cargoLatestVersion(info, requirement)
			: packageManager === "nuget"
				? nugetLatestVersion(
						info.latestIncludingPrerelease,
						info.latestVersion,
						requirement,
					)
				: "excluded" in declaration && declaration.excluded?.size
					? (info.versions?.find(
							(version) => !declaration.excluded?.has(version),
						) ?? "unknown")
					: info.latestVersion;

		const {
			displayVersion: currentVersion,
			status,
			versionDiff,
		} = classifyRequirement(packageManager, requirement, latestVersion);

		return {
			...identity,
			currentVersion,
			declaredRange,
			...(packageManager === "composer" &&
				status === PACKAGE_STATUS.ERROR && {
					error:
						info.latestVersion === "unknown"
							? "No supported stable release"
							: "Unsupported Composer constraint",
				}),
			...(cargo &&
				status === PACKAGE_STATUS.ERROR && {
					error: "No eligible Cargo release",
				}),
			...((packageManager === "go" ||
				packageManager === "docker" ||
				packageManager === "nuget" ||
				packageManager === "github-actions") &&
				status === PACKAGE_STATUS.ERROR && {
					error: "No comparable release found",
				}),
			...(lockedVersion && {
				lockedVersion,
				...(cargo
					? {
							...cargoLockTarget(requirement, lockedVersion, info.versions),
							...(info.yankedVersions?.includes(lockedVersion) && {
								lockedYanked: true as const,
							}),
						}
					: npmLockTarget(requirement, lockedVersion, info)),
			}),
			latestVersion,
			status,
			packageManager,
			description: info.description,
			homepage: info.homepage,
			versionDiff,
			metadata: info.metadata,
		};
	});

	if (checkVulnerabilities) {
		await checkLockedPackages(
			packages,
			allDependencies,
			(name) => {
				const outcome = outcomeByName.get(name);
				if (packageManager !== "npm" && packageManager !== "cargo") return;
				return outcome?.kind === "found" ? outcome.info : {};
			},
			signal,
			(pkg) => pkg.declaredRange,
		);
	}
	const summary = {
		...(checkVulnerabilities && {
			vulnerable: packages.filter((p) => p.security?.status === "affected")
				.length,
		}),
		total: packages.length,
		upToDate: packages.filter((p) => p.status === PACKAGE_STATUS.UP_TO_DATE)
			.length,
		outdated: packages.filter((p) => p.status === PACKAGE_STATUS.OUTDATED)
			.length,
		errors: packages.filter((p) => p.status === PACKAGE_STATUS.ERROR).length,
		// A package with both notices counts once.
		deprecated: packages.filter(
			(p) => p.metadata?.deprecated || p.lockedDeprecated,
		).length,
	};

	return { kind: "ok", result: { packages, summary } };
}

// ---------------------------------------------------------------------------
// Single package lookup
// ---------------------------------------------------------------------------

export type LookupOutcome =
	| { kind: "ok"; result: PackageLookupResult }
	| { kind: "invalid-registry"; validRegistries: string[] }
	| { kind: "invalid-name"; message: string }
	| { kind: "not-found"; name: string; registry: PackageManager }
	| {
			kind: "upstream-error";
			error: string;
			name: string;
			registry: PackageManager;
	  };

/**
 * Looks up a single package. `registry` accepts the public aliases
 * case-insensitively, including packagist for Composer.
 */
export async function lookupPackage(
	registry: string,
	name: string,
	currentVersion?: string,
	signal?: AbortSignal,
): Promise<LookupOutcome> {
	const packageManager = VALID_REGISTRIES[registry.toLowerCase()];
	if (!Object.hasOwn(VALID_REGISTRIES, registry.toLowerCase())) {
		return {
			kind: "invalid-registry",
			validRegistries: Object.keys(VALID_REGISTRIES),
		};
	}

	if (!name || name.length > MAX_PACKAGE_NAME_LENGTH[packageManager]) {
		return { kind: "invalid-name", message: "Invalid package name" };
	}
	if (!isValidPackageName(name, packageManager)) {
		return {
			kind: "invalid-name",
			message: `Invalid package name format for ${packageManager}`,
		};
	}

	if (
		packageManager === "go" &&
		currentVersion &&
		!goVersionMatchesPath(name, currentVersion)
	) {
		return { kind: "invalid-name", message: "Unsupported Go module version" };
	}
	if (packageManager === "docker") {
		const repository = normalizeDockerRepository(name);
		if (!repository || (currentVersion && !dockerTagVersion(currentVersion))) {
			return {
				kind: "invalid-name",
				message: "Unsupported Docker image or tag",
			};
		}
		name = repository;
	}
	if (
		packageManager === "nuget" &&
		currentVersion &&
		!validNugetRequirement(currentVersion)
	) {
		return {
			kind: "invalid-name",
			message: "Unsupported NuGet version requirement",
		};
	}
	if (packageManager === "github-actions") {
		const normalized = normalizeGitHubAction(name);
		if (currentVersion === "") currentVersion = undefined;
		if (
			!normalized ||
			(currentVersion &&
				compareGitHubActionTags(currentVersion, currentVersion) === undefined)
		) {
			return {
				kind: "invalid-name",
				message: "Unsupported GitHub Action or tag",
			};
		}
		name = normalized;
	}
	const outcome = await getPackage(name, packageManager, {
		signal,
		currentVersion,
	});

	if (outcome.kind === "not-found") {
		return { kind: "not-found", name, registry: packageManager };
	}
	if (outcome.kind === "failed") {
		return {
			kind: "upstream-error",
			error: outcome.message,
			name,
			registry: packageManager,
		};
	}
	const { info } = outcome;

	const result: PackageLookupResult = {
		name,
		registry: packageManager,
		latestVersion:
			packageManager === "cargo" && currentVersion
				? cargoLatestVersion(info, currentVersion)
				: packageManager === "nuget"
					? nugetLatestVersion(
							info.latestIncludingPrerelease,
							info.latestVersion,
							currentVersion,
						)
					: info.latestVersion,
		description: info.description,
		homepage: info.homepage,
		registryUrl: REGISTRY_WEB_URLS[packageManager](name),
		checkedAt: new Date().toISOString(),
	};

	if (info.metadata) result.metadata = info.metadata;

	if (currentVersion) {
		result.currentVersion = currentVersion;
		const { status, versionDiff } = classifyRequirement(
			packageManager,
			currentVersion,
			result.latestVersion,
		);
		result.status = status;
		if (versionDiff) result.versionDiff = versionDiff;
	}

	return { kind: "ok", result };
}
