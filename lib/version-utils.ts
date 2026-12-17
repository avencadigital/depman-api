import * as pep440 from "@renovatebot/pep440";
import * as semver from "semver";
import { compareDockerTags } from "./docker";
import { compareGitHubActionTags } from "./github-actions";
import { goVersion } from "./go-modules";
import { nugetOutdated, validNugetRequirement } from "./nuget";
import {
	PACKAGE_STATUS,
	type PackageManager,
	type PackageStatus,
	type VersionDiff,
} from "./types";

// Internal sentinel for an unpinned pip dependency; never leaves this module
// except as the legacy displayVersion ("latest") for pip.
const UNPINNED = "latest";

const PIP_CLAUSE = /^(~=|===?|!=|<=|>=|<|>)\s*(\S+)$/;
const isPep440Version = (version: string) =>
	pep440.valid(version.replace(/\.\*$/, "")) !== null;

// The VS Code client edits the first pip clause. Evaluate the entire
// specifier separately so the displayed version never decides compatibility.
// Only a PEP 440 version is shown, so free text (URLs, "===anything") never
// reaches the response.
export function displayVersion(
	ecosystem: PackageManager,
	requirement: string,
): string {
	if (ecosystem === "cargo") return cargoRequirement(requirement) ?? "unknown";
	if (ecosystem === "nuget")
		return validNugetRequirement(requirement) ? requirement : "unknown";
	if (ecosystem !== "pip") return requirement;
	const version = requirement
		.split(",", 1)[0]
		.trim()
		.replace(/^[<>=!~]+/, "")
		.trim();
	if (!version) return UNPINNED;
	return isPep440Version(version) ? version : "unknown";
}

const CARGO_CLAUSE =
	/^(\^|~|=|>=?|<=?)? *(0|[1-9]\d*)(?:\.(0|[1-9]\d*|[xX*]))?(?:\.(0|[1-9]\d*|[xX*]))?(-[\w.-]+)?(\+[\w.-]+)?$/;

function cargoComparators(requirement: string) {
	if (requirement.length > 512) return undefined;
	const raw = requirement.trim();
	if (/^[xX*]$/.test(raw)) return [];
	const parts = raw.split(",");
	if (parts.length > 32) return undefined;
	const comparators = [];
	for (const part of parts) {
		const match = CARGO_CLAUSE.exec(part.trim());
		if (!match) return undefined;
		const [, operator, major, minor, patch, pre = "", build = ""] = match;
		const minorWildcard = /^[xX*]$/.test(minor ?? "");
		const patchWildcard = /^[xX*]$/.test(patch ?? "");
		if (minorWildcard && patch && !patchWildcard) return undefined;
		const wildcard = minorWildcard || patchWildcard;
		const precision =
			!minor || minorWildcard ? 1 : !patch || patchWildcard ? 2 : 3;
		if ((pre || build) && precision !== 3) return undefined;
		const version = semver.parse(
			`${major}.${precision >= 2 ? minor : 0}.${precision === 3 ? patch : 0}${pre}${build}`,
		);
		if (!version) return undefined;
		comparators.push({
			operator: operator ?? (wildcard ? "=" : "^"),
			precision,
			version,
		});
	}
	return comparators;
}

export function cargoRequirement(requirement: string): string | undefined {
	return cargoComparators(requirement) ? requirement.trim() : undefined;
}

export function cargoRelease(version: string): boolean {
	const parsed = semver.parse(version);
	return (
		parsed !== null &&
		parsed.raw ===
			`${parsed.version}${parsed.build.length ? `+${parsed.build.join(".")}` : ""}`
	);
}

export function cargoSatisfies(version: string, requirement: string): boolean {
	if (!cargoRelease(version)) return false;
	const candidate = new semver.SemVer(version);
	const comparators = cargoComparators(requirement);
	if (!comparators) return false;
	if (
		candidate.prerelease.length &&
		!comparators.some(
			({ version }) =>
				version.prerelease.length &&
				candidate.major === version.major &&
				candidate.minor === version.minor &&
				candidate.patch === version.patch,
		)
	)
		return false;

	return comparators.every(({ operator, precision, version }) => {
		const major = candidate.major - version.major;
		const minor = candidate.minor - version.minor;
		const patch = candidate.patch - version.patch;
		const prerelease = candidate.comparePre(version);
		const order =
			major ||
			(precision >= 2 ? minor : 0) ||
			(precision === 3 ? patch || prerelease : 0);
		const exact = order === 0 && prerelease === 0;
		switch (operator) {
			case "=":
				return exact;
			case ">":
				return order > 0;
			case ">=":
				return exact || order > 0;
			case "<":
				return order < 0;
			case "<=":
				return exact || order < 0;
			case "~":
				return (
					major === 0 &&
					(precision === 1 || minor === 0) &&
					(order || prerelease) >= 0
				);
			default:
				if (major !== 0) return false;
				if (precision === 1) return true;
				if (version.major === 0 && minor !== 0) return false;
				if (precision === 2) return minor >= 0;
				if (version.major === 0 && version.minor === 0 && patch !== 0)
					return false;
				return order >= 0;
		}
	});
}

// Returns a pip requirement as a PEP 440 specifier with all clauses, in order
// and without whitespace, or undefined when it is unpinned or any clause is
// not "operator version". Plain versions from single-package clients become
// "==version".
export function pipSpecifier(requirement: string): string | undefined {
	const raw = requirement.trim();
	const clauses = (pep440.valid(raw) ? `==${raw}` : raw)
		.split(",")
		.map((clause) => clause.trim().match(PIP_CLAUSE));
	if (
		!clauses.every(
			(match) =>
				match &&
				// Wildcards are only defined for == and !=.
				(match[1] === "==" || match[1] === "!="
					? isPep440Version(match[2])
					: pep440.valid(match[2]) !== null),
		)
	)
		return undefined;
	const spec = clauses.map((match) => `${match?.[1]}${match?.[2]}`).join(",");
	return pep440.validRange(spec) ? spec : undefined;
}

function comparePip(requirement: string, latest: string): PackageStatus {
	if (!pep440.valid(latest)) return PACKAGE_STATUS.ERROR;
	const raw = requirement.trim();
	if (!raw || raw === UNPINNED || raw === "*") return PACKAGE_STATUS.UP_TO_DATE;
	const spec = pipSpecifier(raw);
	if (!spec) return PACKAGE_STATUS.ERROR;
	return pep440.satisfies(latest, spec)
		? PACKAGE_STATUS.UP_TO_DATE
		: PACKAGE_STATUS.OUTDATED;
}

// Composer's ~1.2 allows 1.9, while ~1.2.3 stops before 1.3.
// Bare partial versions are exact. Do not coerce branches or stability flags.
function compareComposer(requirement: string, latest: string): PackageStatus {
	if (!semver.valid(latest) || !requirement.trim() || requirement.length > 512)
		return PACKAGE_STATUS.ERROR;
	const alternatives = requirement.split(/\|\|?/);
	let accepted = false;
	for (const alternative of alternatives) {
		const clauses = alternative
			.trim()
			.replace(/([~^=<>!])\s+/g, "$1")
			.split(/\s*,\s*|\s+/);
		let matches = true;
		for (const clause of clauses) {
			const part =
				/^(~|\^|!=|>=?|<=?|==?)?v?(\d+(?:\.\d+){0,2}|\*|\d+(?:\.\d+)?\.\*)$/.exec(
					clause,
				);
			if (!part) return PACKAGE_STATUS.ERROR;
			const [, op = "", value] = part;
			if (value.includes("*")) {
				if (op || !semver.validRange(value)) return PACKAGE_STATUS.ERROR;
				matches &&= semver.satisfies(latest, value);
				continue;
			}
			const exact = value.split(".").concat("0", "0").slice(0, 3).join(".");
			if (!semver.valid(exact)) return PACKAGE_STATUS.ERROR;
			if (op === "!=") matches &&= !semver.eq(latest, exact);
			else if (op === "~" && value.split(".").length < 3) {
				matches &&=
					semver.gte(latest, exact) &&
					semver.major(latest) === semver.major(exact);
			} else {
				const operator = op === "==" ? "=" : op;
				matches &&= semver.satisfies(
					latest,
					operator + (op === "^" ? value : exact),
				);
			}
		}
		accepted ||= matches;
	}
	return accepted ? PACKAGE_STATUS.UP_TO_DATE : PACKAGE_STATUS.OUTDATED;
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
	if (ecosystem === "nuget" || ecosystem === "github-actions") {
		const order =
			ecosystem === "github-actions"
				? compareGitHubActionTags(current, latest)
				: undefined;
		const outdated =
			ecosystem === "nuget"
				? nugetOutdated(requirement, latest)
				: order === undefined
					? undefined
					: order < 0;
		return {
			displayVersion: current,
			status:
				outdated === undefined
					? PACKAGE_STATUS.ERROR
					: outdated
						? PACKAGE_STATUS.OUTDATED
						: PACKAGE_STATUS.UP_TO_DATE,
		};
	}
	if (ecosystem === "go" || ecosystem === "docker") {
		const currentGo = ecosystem === "go" ? goVersion(current) : undefined;
		const latestGo = ecosystem === "go" ? goVersion(latest) : undefined;
		const order =
			ecosystem === "docker"
				? compareDockerTags(current, latest)
				: currentGo && latestGo
					? semver.compare(currentGo, latestGo)
					: undefined;
		return {
			displayVersion: current,
			status:
				order === undefined
					? PACKAGE_STATUS.ERROR
					: order < 0
						? PACKAGE_STATUS.OUTDATED
						: PACKAGE_STATUS.UP_TO_DATE,
			versionDiff:
				ecosystem === "go" && order !== undefined && order < 0
					? calculateVersionDiff(current, latest)
					: undefined,
		};
	}
	if (ecosystem === "cargo") {
		return {
			displayVersion: current,
			status:
				current === "unknown" || !cargoRelease(latest)
					? PACKAGE_STATUS.ERROR
					: cargoSatisfies(latest, requirement)
						? PACKAGE_STATUS.UP_TO_DATE
						: PACKAGE_STATUS.OUTDATED,
		};
	}
	if (ecosystem === "composer") {
		return {
			displayVersion: current,
			status: compareComposer(requirement, latest),
		};
	}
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
