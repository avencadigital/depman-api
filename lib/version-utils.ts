import * as pep440 from "@renovatebot/pep440";
import * as semver from "semver";
import {
	PACKAGE_STATUS,
	type PackageManager,
	type PackageStatus,
	type VersionDiff,
} from "./types";

// Internal sentinel for an unpinned pip dependency; never leaves this module
// except as the legacy displayVersion ("latest") for pip.
const UNPINNED = "latest";

// The VS Code client edits the first pip clause. Evaluate the entire
// specifier separately so the displayed version never decides compatibility.
export function displayVersion(
	ecosystem: PackageManager,
	requirement: string,
): string {
	if (ecosystem !== "pip") return requirement;
	return (
		requirement
			.split(",", 1)[0]
			.trim()
			.replace(/^[<>=!~]+/, "")
			.trim() || UNPINNED
	);
}

function comparePip(requirement: string, latest: string): PackageStatus {
	if (!pep440.valid(latest)) return PACKAGE_STATUS.ERROR;
	const raw = requirement.trim();
	if (!raw || raw === UNPINNED || raw === "*") return PACKAGE_STATUS.UP_TO_DATE;
	// Single-package clients also pass plain versions without a specifier.
	const spec = pep440.valid(raw) ? `==${raw}` : raw;
	if (!pep440.validRange(spec)) return PACKAGE_STATUS.ERROR;
	return pep440.satisfies(latest, spec)
		? PACKAGE_STATUS.UP_TO_DATE
		: PACKAGE_STATUS.OUTDATED;
}

// Single entry point: raw requirement + registry latest -> what to report.
export function classifyRequirement(
	ecosystem: PackageManager,
	requirement: string,
	latest: string,
): {
	displayVersion: string;
	status: PackageStatus;
	versionDiff?: VersionDiff;
} {
	const current = displayVersion(ecosystem, requirement);
	const status =
		ecosystem === "pip"
			? comparePip(requirement, latest)
			: compareVersions(current, latest);
	// A range boundary or exclusion is not an installed version.
	const canDiff =
		ecosystem !== "pip" ||
		(/^(?:===?\s*)?\d+(?:\.\d+){0,2}$/.test(requirement.trim()) &&
			/^\d+(?:\.\d+){0,2}$/.test(latest));
	return {
		displayVersion: current,
		status,
		versionDiff:
			status === PACKAGE_STATUS.OUTDATED && canDiff
				? calculateVersionDiff(current, latest)
				: undefined,
	};
}

export function cleanVersion(version: string): string {
	return version
		.replace(/[\^~>=<]/g, "")
		.replace(/^v/i, "")
		.trim();
}

// Plain semver.coerce() silently drops any prerelease tag (e.g. "1.0.0-beta"
// coerces to "1.0.0"), which would hide a package pinned to a prerelease
// version from ever showing as outdated once the stable release ships.
function coerceVersion(version: string) {
	return semver.coerce(version, { includePrerelease: true });
}

export function calculateVersionDiff(
	current: string,
	latest: string,
): VersionDiff | undefined {
	try {
		const cleanCurrent = cleanVersion(current);
		const cleanLatest = cleanVersion(latest);
		if (
			cleanCurrent === cleanLatest ||
			cleanCurrent === "any" ||
			cleanCurrent === "*" ||
			cleanCurrent === "x" ||
			latest === "unknown" ||
			current === "unknown"
		)
			return undefined;

		const currentSemver = coerceVersion(cleanCurrent);
		const latestSemver = coerceVersion(cleanLatest);
		if (!currentSemver || !latestSemver) return undefined;
		if (semver.gte(currentSemver, latestSemver))
			return {
				majorsBehind: 0,
				minorsBehind: 0,
				patchesBehind: 0,
				hasBreakingChanges: false,
				urgency: "none",
			};

		const majorsBehind = latestSemver.major - currentSemver.major;
		const minorsBehind =
			majorsBehind === 0 ? latestSemver.minor - currentSemver.minor : 0;
		const patchesBehind =
			majorsBehind === 0 && minorsBehind === 0
				? latestSemver.patch - currentSemver.patch
				: 0;
		const hasBreakingChanges = majorsBehind > 0;

		let urgency: VersionDiff["urgency"];
		if (majorsBehind >= 3) urgency = "critical";
		else if (majorsBehind >= 2) urgency = "high";
		else if (majorsBehind >= 1) urgency = "medium";
		else if (minorsBehind >= 5) urgency = "medium";
		else if (minorsBehind >= 1 || patchesBehind >= 1) urgency = "low";
		else urgency = "none";

		return {
			majorsBehind,
			minorsBehind,
			patchesBehind,
			hasBreakingChanges,
			urgency,
		};
	} catch {
		return undefined;
	}
}

const RANGE_OPERATOR_PATTERN = /[\^~<>=]|\s/;

export function compareVersions(
	current: string,
	latest: string,
): PackageStatus {
	if (latest === "unknown" || current === "unknown")
		return PACKAGE_STATUS.ERROR;
	if (latest === "latest" || current === "latest")
		return PACKAGE_STATUS.UP_TO_DATE;
	try {
		const cleanCurrent = cleanVersion(current);
		const cleanLatest = cleanVersion(latest);
		if (cleanCurrent === "any" || cleanCurrent === "*" || cleanCurrent === "x")
			return PACKAGE_STATUS.UP_TO_DATE;
		if (current === latest) return PACKAGE_STATUS.UP_TO_DATE;

		const latestSemver = coerceVersion(cleanLatest);
		if (!latestSemver) return PACKAGE_STATUS.ERROR;

		// A range like "^5.0.0" is up to date whenever the latest release still
		// satisfies it. Coercing both sides down to plain versions (below)
		// would flag it as outdated as soon as latest moved past the range's
		// floor, even though the range already allows that release.
		const trimmedCurrent = current.trim();
		if (RANGE_OPERATOR_PATTERN.test(trimmedCurrent)) {
			const validRange = semver.validRange(trimmedCurrent);
			if (validRange) {
				return semver.satisfies(latestSemver, validRange, {
					includePrerelease: true,
				})
					? PACKAGE_STATUS.UP_TO_DATE
					: PACKAGE_STATUS.OUTDATED;
			}
		}

		const currentSemver = coerceVersion(cleanCurrent);
		if (!currentSemver) return PACKAGE_STATUS.ERROR;
		if (semver.lt(currentSemver, latestSemver)) return PACKAGE_STATUS.OUTDATED;
		return PACKAGE_STATUS.UP_TO_DATE;
	} catch {
		return PACKAGE_STATUS.ERROR;
	}
}
