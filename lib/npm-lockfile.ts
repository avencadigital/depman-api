// Matches direct npm dependencies to package-lock.json evidence. Anything
// missing, stale or ambiguous stays unknown: the name is simply left out.
// Only top-level entries are read (no nested node_modules guessing), and
// `resolved` URLs are never read, so nothing from the lockfile is fetched.

import * as semver from "semver";
import type { RegistryPackage } from "./package-services";
import { npmDeclarations } from "./parsers";

type Json = Record<string, unknown>;

function asObject(value: unknown): Json | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Json)
		: undefined;
}

function own(record: Json | undefined, key: string): unknown {
	return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * Returns the locked version of each direct dependency whose lockfile entry
 * is unambiguous. Accepts lockfileVersion 1, 2 and 3; never throws.
 */
export function npmLockedVersions(
	content: string,
	dependencies: Record<string, string>,
): Record<string, string> {
	let lock: Json | undefined;
	try {
		lock = asObject(JSON.parse(content));
	} catch {
		return {};
	}
	const lockfileVersion = own(lock, "lockfileVersion");
	if (lockfileVersion !== 1 && lockfileVersion !== 2 && lockfileVersion !== 3)
		return {};

	const packages = asObject(own(lock, "packages"));
	const root = asObject(own(packages, ""));
	// v2 and v3 must record the manifest declarations to rule out a stale lock.
	if (lockfileVersion !== 1 && !root) return {};
	const declared = root ? npmDeclarations(root) : undefined;
	const v1Dependencies = asObject(own(lock, "dependencies"));

	const locked: Record<string, string> = {};
	for (const [name, range] of Object.entries(dependencies)) {
		// Aliases, workspaces, paths, tags and URLs are not semver ranges.
		if (/^(npm|workspace|file|link):/.test(range)) continue;
		const validRange = semver.validRange(range);
		if (!validRange) continue;

		let entry: Json | undefined;
		if (lockfileVersion === 1) {
			entry = asObject(own(v1Dependencies, name));
		} else {
			if (own(declared, name) !== range) continue;
			entry = asObject(own(packages, `node_modules/${name}`));
			const entryName = own(entry, "name");
			if (own(entry, "link") === true) continue;
			if (entryName !== undefined && entryName !== name) continue;
		}
		const version = own(entry, "version");
		if (typeof version !== "string" || semver.valid(version) !== version)
			continue;
		if (!semver.satisfies(version, validRange)) continue;
		locked[name] = version;
	}
	return locked;
}

/**
 * Compares a locked version with the registry releases already fetched:
 * the highest non-deprecated version the range allows without a downgrade,
 * and any deprecation notice on the locked release.
 */
export function npmLockTarget(
	range: string,
	lockedVersion: string,
	info: RegistryPackage,
): { latestWithinRange?: string; lockedDeprecated?: string | true } {
	const result: {
		latestWithinRange?: string;
		lockedDeprecated?: string | true;
	} = {};
	const notice = info.deprecatedVersions?.[lockedVersion];
	if (notice) result.lockedDeprecated = notice;
	const highest = semver.maxSatisfying(
		info.versions?.filter((version) => !info.deprecatedVersions?.[version]) ??
			[],
		range,
	);
	if (highest && semver.gte(highest, lockedVersion))
		result.latestWithinRange = highest;
	else if (highest && !notice) result.latestWithinRange = lockedVersion;
	return result;
}
