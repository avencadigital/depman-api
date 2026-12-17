import * as semver from "semver";
import { parse } from "smol-toml";
import { MAX_PACKAGE_NAME_LENGTH, PACKAGE_NAME_PATTERNS } from "./constants";
import type { RegistryPackage } from "./package-services";
import { cargoRequirement, cargoSatisfies } from "./version-utils";

type Table = Record<string, unknown>;

function table(value: unknown): Table | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Table)
		: undefined;
}

const SECTIONS = {
	dependencies: "normal",
	"dev-dependencies": "dev",
	"build-dependencies": "build",
} as const;
const PUBLIC_INDEX = "https://github.com/rust-lang/crates.io-index";
const SPARSE_INDEX = "https://index.crates.io/";
const PUBLIC_LOCK_SOURCES = [
	`registry+${PUBLIC_INDEX}`,
	`sparse+${SPARSE_INDEX}`,
];

export interface CargoDependency {
	name: string;
	alias?: string;
	target?: string;
	dependencyKind: (typeof SECTIONS)[keyof typeof SECTIONS] | "workspace";
	requirement?: string;
	error?: string;
}

export interface CargoManifest {
	packageManager: "cargo";
	dependencies: CargoDependency[];
	owner?: { name: string; version?: string };
}

function validName(name: string) {
	return (
		name.length <= MAX_PACKAGE_NAME_LENGTH.cargo &&
		PACKAGE_NAME_PATTERNS.cargo.test(name)
	);
}

function unsupportedSource(options: Table | undefined, overridden: boolean) {
	if (overridden)
		return "Cargo dependencies with a patch or replacement are not supported";
	if (!options) return;
	if (Object.hasOwn(options, "git"))
		return "Cargo Git dependencies are not supported";
	if (Object.hasOwn(options, "path"))
		return "Cargo path dependencies are not supported";
	if (Object.hasOwn(options, "workspace"))
		return "Inherited Cargo workspace dependencies are not supported";
	if (
		Object.hasOwn(options, "registry-index") ||
		(Object.hasOwn(options, "registry") && options.registry !== "crates-io")
	) {
		return "Cargo dependencies from custom registries are not supported";
	}
}

function overriddenCrates(manifest: Table): Set<string> {
	const names = new Set<string>();
	const publicRegistries = [
		"crates-io",
		PUBLIC_INDEX,
		SPARSE_INDEX,
		...PUBLIC_LOCK_SOURCES,
	];
	for (const [registry, patches] of Object.entries(
		table(manifest.patch) ?? {},
	)) {
		if (
			!publicRegistries.some(
				(source) => source.replace(/\/$/, "") === registry.replace(/\/$/, ""),
			)
		) {
			continue;
		}
		for (const [key, declaration] of Object.entries(table(patches) ?? {})) {
			const name = table(declaration)?.package;
			names.add(typeof name === "string" ? name : key);
		}
	}
	for (const key of Object.keys(table(manifest.replace) ?? {})) {
		names.add(key.split(":", 1)[0]);
	}
	return names;
}

export function fromCargo(
	content: string,
	fileName?: string,
): CargoManifest | null {
	const hinted = fileName?.toLowerCase() === "cargo.toml";
	if (!hinted && fileName) return null;
	if (
		!hinted &&
		!/^\s*(?:\[\s*["']?(?:package|workspace|dependencies|dev-dependencies|build-dependencies|target)["']?\s*[.\]]|(?:package|workspace|dependencies|dev-dependencies|build-dependencies|target)[ \t]*(?:\.|=(?!=)))/m.test(
			content,
		)
	)
		return null;
	let manifest: Table;
	try {
		manifest = parse(content);
	} catch {
		throw new Error("Invalid Cargo.toml");
	}
	if (
		!["package", "workspace", "target", ...Object.keys(SECTIONS)].some((key) =>
			table(manifest[key]),
		)
	) {
		throw new Error("Expected a Cargo.toml manifest");
	}
	const overrides = overriddenCrates(manifest);
	const dependencies: CargoDependency[] = [];

	function collectSection(
		sections: Table,
		section: string,
		dependencyKind: CargoDependency["dependencyKind"],
		target?: string,
	) {
		if (!Object.hasOwn(sections, section)) return;
		const declarations = table(sections[section]);
		if (!declarations) throw new Error("Invalid Cargo dependency table");
		for (const [alias, declaration] of Object.entries(declarations)) {
			const options = table(declaration);
			const name =
				typeof options?.package === "string" ? options.package : alias;
			const dependency: CargoDependency = {
				name: validName(name) ? name : "unknown",
				...(name !== alias && validName(alias) && { alias }),
				dependencyKind,
				target,
			};
			const raw =
				typeof declaration === "string" ? declaration : options?.version;
			const requirement =
				typeof raw === "string" ? cargoRequirement(raw) : undefined;
			const sourceError = unsupportedSource(options, overrides.has(name));
			if (
				!validName(name) ||
				!validName(alias) ||
				(options &&
					Object.hasOwn(options, "package") &&
					typeof options.package !== "string")
			) {
				dependency.error = "Invalid crate name";
			} else if (sourceError) {
				dependency.error = sourceError;
			} else if (!requirement) {
				dependency.error = "Unsupported Cargo version requirement";
			} else {
				dependency.requirement = requirement;
			}
			dependencies.push(dependency);
		}
	}

	function collect(sections: Table, target?: string) {
		for (const [section, dependencyKind] of Object.entries(SECTIONS)) {
			collectSection(sections, section, dependencyKind, target);
		}
	}

	collect(manifest);
	const workspace = table(manifest.workspace);
	if (workspace) collectSection(workspace, "dependencies", "workspace");
	for (const [target, sections] of Object.entries(
		table(manifest.target) ?? {},
	)) {
		if (target.length > 512 || /\p{Cc}/u.test(target)) {
			throw new Error("Invalid Cargo target");
		}
		const targetTable = table(sections);
		if (targetTable) collect(targetTable, target);
	}
	const pkg = table(manifest.package);
	const name = pkg?.name;
	const version = pkg?.version;
	return {
		packageManager: "cargo",
		dependencies,
		...(typeof name === "string" &&
			validName(name) && {
				owner: {
					name,
					version: typeof version === "string" ? version : undefined,
				},
			}),
	};
}

/** Retain only direct edges of the local package named by the manifest. */
export function cargoLockedVersions(content: string, manifest: CargoManifest) {
	const result = new Map<CargoDependency, string>();
	const { owner } = manifest;
	if (!owner) return result;
	let lock: Table;
	try {
		lock = parse(content);
	} catch {
		return result;
	}
	if (
		lock.version !== undefined &&
		![1, 2, 3, 4].some((version) => version === lock.version)
	)
		return result;
	if (!Array.isArray(lock.package)) return result;
	const packages = lock.package
		.map(table)
		.filter((entry) => entry !== undefined);
	const local = packages.filter(
		(entry) =>
			entry.name === owner.name &&
			!Object.hasOwn(entry, "source") &&
			(owner.version === undefined || entry.version === owner.version),
	);
	if (local.length !== 1 || !Array.isArray(local[0].dependencies))
		return result;
	const byName = new Map<string, Table[]>();
	for (const entry of packages) {
		if (typeof entry.name !== "string") continue;
		const group = byName.get(entry.name) ?? [];
		group.push(entry);
		byName.set(entry.name, group);
	}
	const direct = new Map<string, Table[]>();
	const unresolved = new Set<string>();
	for (const edge of local[0].dependencies) {
		if (typeof edge !== "string") return result;
		const match = /^([\w-]+)(?: ([^ ]+)(?: \(([^)]+)\))?)?$/.exec(edge);
		if (!match) return result;
		const [, name, version, source] = match;
		const candidates = byName
			.get(name)
			?.filter(
				(entry) =>
					(!version || entry.version === version) &&
					(!source || entry.source === source),
			);
		// Keep every possible resolution so ambiguity can never be hidden by
		// ignoring entries from a different registry or a git repository.
		if (candidates?.length !== 1) {
			unresolved.add(name);
			continue;
		}
		const entries = direct.get(name) ?? [];
		entries.push(...candidates);
		direct.set(name, entries);
	}
	for (const dependency of manifest.dependencies) {
		const { name, requirement } = dependency;
		if (
			!requirement ||
			dependency.error ||
			dependency.dependencyKind === "workspace" ||
			unresolved.has(name)
		)
			continue;
		const matches = [...new Set(direct.get(name))].filter(
			(entry) =>
				typeof entry.version === "string" &&
				cargoSatisfies(entry.version, requirement),
		);
		if (matches.length === 1) {
			const { source, version } = matches[0];
			if (
				typeof source === "string" &&
				PUBLIC_LOCK_SOURCES.includes(source) &&
				typeof version === "string"
			)
				result.set(dependency, version);
		}
	}
	return result;
}

export function cargoLockTarget(
	requirement: string,
	lockedVersion: string,
	versions: string[] = [],
) {
	const latestWithinRange = versions.find(
		(version) =>
			semver.gte(version, lockedVersion) &&
			cargoSatisfies(version, requirement),
	);
	return latestWithinRange ? { latestWithinRange } : {};
}

export function cargoLatestVersion(
	info: RegistryPackage,
	requirement: string,
): string {
	const prerelease = info.versions?.find(
		(version) =>
			semver.prerelease(version) && cargoSatisfies(version, requirement),
	);
	return prerelease &&
		(info.latestVersion === "unknown" ||
			semver.gt(prerelease, info.latestVersion))
		? prerelease
		: info.latestVersion;
}
