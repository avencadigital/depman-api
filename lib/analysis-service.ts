// Transport-agnostic business logic shared by the REST routes (lib/app.ts)
// and the MCP tools (lib/mcp/server.ts). Functions here never build HTTP
// responses: they return typed outcomes that each transport maps to its own
// format, so the REST contract stays exactly as the extensions expect.
// Each function owns validation of its domain input (file name sanitizing and
// extension check, package names, registries); adapters only handle
// transport-level checks (body size, JSON shape, schema).

import { alternativeLockedVersions } from "./alternative-lockfiles";
import {
	ALLOWED_EXTENSIONS,
	MAX_PACKAGE_NAME_LENGTH,
	MAX_PACKAGES_PER_ANALYSIS,
	PACKAGE_NAME_PATTERNS,
	REGISTRY_WEB_URLS,
	VALID_REGISTRIES,
} from "./constants";
import { npmLockedVersions, npmLockTarget } from "./npm-lockfile";
import { checkLockedPackages } from "./osv";
import { getPackage, getPackages } from "./package-services";
import { type ParsedManifest, parseManifest } from "./parsers";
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
	return ALLOWED_EXTENSIONS.some((ext) => fileName.toLowerCase().endsWith(ext));
}

function isValidPackageName(
	name: string,
	packageManager: PackageManager,
): boolean {
	return (
		name.length <= MAX_PACKAGE_NAME_LENGTH[packageManager] &&
		PACKAGE_NAME_PATTERNS[packageManager].test(name)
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
	const cleanFileName = fileName ? sanitizeFileName(fileName) : undefined;
	// A name that sanitizes to "" is treated as absent: no extension check.
	if (cleanFileName && !hasValidExtension(cleanFileName)) {
		return { kind: "invalid-file-type" };
	}

	let packageData: ParsedManifest;
	try {
		packageData = parseManifest(content, cleanFileName);
	} catch (error) {
		return {
			kind: "parse-error",
			message: error instanceof Error ? error.message : "Unknown parse error",
		};
	}

	const allDependencies = packageData.dependencies;
	const packageNames = Object.keys(allDependencies);

	if (packageNames.length === 0) {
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

	if (packageNames.length > MAX_PACKAGES_PER_ANALYSIS) {
		return {
			kind: "too-many-packages",
			count: packageNames.length,
			max: MAX_PACKAGES_PER_ANALYSIS,
		};
	}

	const { packageManager } = packageData;
	const isDirect = (name: string) =>
		packageManager === "pip" && allDependencies[name] === "url";
	const packagesToCheck = packageNames
		.filter(
			(name) => !isDirect(name) && isValidPackageName(name, packageManager),
		)
		.map((name) => ({ name, manager: packageManager }));
	const outcomes = await getPackages(packagesToCheck, { signal });
	const outcomeByName = new Map(
		packagesToCheck.map(({ name }, i) => [name, outcomes[i]]),
	);
	// Other ecosystems ignore the lockfile: their fields stay unknown.
	const lockedVersions =
		!lockfile || packageManager !== "npm"
			? {}
			: lockfile.fileName === "package-lock.json"
				? npmLockedVersions(lockfile.content, allDependencies)
				: alternativeLockedVersions(
						lockfile.fileName,
						lockfile.content,
						allDependencies,
						lockfile.importer,
					);

	const packages: PackageInfo[] = packageNames.map((packageName) => {
		const outcome = outcomeByName.get(packageName);
		const requirement = allDependencies[packageName];
		const lockedVersion = Object.hasOwn(lockedVersions, packageName)
			? lockedVersions[packageName]
			: undefined;
		// Only a validated specifier is returned: never a URL, marker or free text.
		const declaredRange =
			packageManager === "pip" ? pipSpecifier(requirement) : undefined;

		if (outcome?.kind !== "found") {
			return {
				name: packageName,
				currentVersion: isDirect(packageName)
					? requirement
					: displayVersion(packageManager, requirement),
				declaredRange,
				...(lockedVersion && { lockedVersion }),
				latestVersion: "unknown",
				status: PACKAGE_STATUS.ERROR,
				packageManager,
				error: isDirect(packageName)
					? "Direct URL dependencies are not supported"
					: !outcome
						? "Invalid package name"
						: outcome.kind === "not-found"
							? "Package not found"
							: outcome.message,
			};
		}
		const { info } = outcome;

		const {
			displayVersion: currentVersion,
			status,
			versionDiff,
		} = classifyRequirement(packageManager, requirement, info.latestVersion);

		return {
			name: packageName,
			currentVersion,
			declaredRange,
			...(packageManager === "composer" &&
				status === PACKAGE_STATUS.ERROR && {
					error:
						info.latestVersion === "unknown"
							? "No supported stable release"
							: "Unsupported Composer constraint",
				}),
			...(lockedVersion && {
				lockedVersion,
				...npmLockTarget(requirement, lockedVersion, info),
			}),
			latestVersion: info.latestVersion,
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
				if (!outcome || packageManager !== "npm") return;
				return outcome.kind === "found" ? outcome.info : {};
			},
			signal,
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
	if (!PACKAGE_NAME_PATTERNS[packageManager].test(name)) {
		return {
			kind: "invalid-name",
			message: `Invalid package name format for ${packageManager}`,
		};
	}

	const outcome = await getPackage(name, packageManager, { signal });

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
		latestVersion: info.latestVersion,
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
			info.latestVersion,
		);
		result.status = status;
		if (versionDiff) result.versionDiff = versionDiff;
	}

	return { kind: "ok", result };
}
