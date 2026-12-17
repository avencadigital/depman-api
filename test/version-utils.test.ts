import { describe, expect, it } from "vitest";
import {
	calculateVersionDiff,
	classifyRequirement,
	cleanVersion,
	compareVersions,
	displayVersion,
	pipSpecifier,
} from "@/lib/version-utils";

describe("NuGet requirements", () => {
	it.each([
		["1.0.0", "1.0.0.1", "up-to-date"],
		["1.0", "2.0", "up-to-date"],
		["2.0", "1.0", "error"],
		["[1.0]", "1.0.0", "up-to-date"],
		["[1.0]", "1.0.1", "outdated"],
		["[99.0]", "13.0", "error"],
		["[1.0,2.0)", "2.0.0", "outdated"],
		["(,2.0]", "2.0.0", "up-to-date"],
		["(1.0,)", "1.0.0", "error"],
		["[1.0,)", "2.0.0", "up-to-date"],
		["[2.0,1.0]", "2.0.0", "error"],
		["[1.0.0-rc.2]", "1.0.0-rc.10", "outdated"],
		["1.0.0-rc.2", "1.0.0-rc.10", "up-to-date"],
		["1.0.0-BETA.1+build", "1.0.0-beta.1", "up-to-date"],
		["1.0.0", "2.0.0-rc.1", "error"],
		["1.0.*", "1.0.1", "error"],
	])("reports %s vs %s as %s", (requirement, latest, status) => {
		expect(classifyRequirement("nuget", requirement, latest).status).toBe(
			status,
		);
	});
});

describe("cleanVersion", () => {
	it.each([
		["^1.2.3", "1.2.3"],
		["~1.2.3", "1.2.3"],
		[">=1.2.3", "1.2.3"],
		["v1.2.3", "1.2.3"],
		[" 1.2.3 ", "1.2.3"],
	])("%j -> %j", (input, expected) => {
		expect(cleanVersion(input)).toBe(expected);
	});
});

describe("compareVersions", () => {
	it.each([
		// exact versions
		["1.2.3", "1.2.3", "up-to-date"],
		["1.2.3", "1.2.4", "outdated"],
		["2.0.0", "1.9.9", "up-to-date"],
		["1.2", "1.2.1", "outdated"],
		// ranges: up to date while latest satisfies them
		["^4.0.0", "4.13.7", "up-to-date"],
		["^4.0.0", "5.0.0", "outdated"],
		["~18.2.0", "18.2.9", "up-to-date"],
		["~18.2.0", "18.3.0", "outdated"],
		[">=1.0.0 <2.0.0", "1.9.0", "up-to-date"],
		["<2.0.0", "2.0.0", "outdated"],
		[">2.0.0", "2.0.0", "outdated"],
		["<=2.0.0", "2.0.0", "up-to-date"],
		[">=2.0.0", "2.0.0", "up-to-date"],
		// prereleases are not hidden by coercion
		["1.0.0-beta.1", "1.0.0", "outdated"],
		// wildcards and special values
		["*", "9.9.9", "up-to-date"],
		["x", "9.9.9", "up-to-date"],
		["any", "9.9.9", "up-to-date"],
		["latest", "9.9.9", "up-to-date"],
		["1.0.0", "unknown", "error"],
		["unknown", "1.0.0", "error"],
		["not-a-version", "1.0.0", "error"],
	])("current %j vs latest %j -> %s", (current, latest, expected) => {
		expect(compareVersions(current, latest)).toBe(expected);
	});
});

describe("calculateVersionDiff", () => {
	it.each([
		["1.0.0", "1.0.1", [0, 0, 1, false, "low"]],
		["1.0.0", "1.2.0", [0, 2, 0, false, "low"]],
		["1.0.0", "1.5.0", [0, 5, 0, false, "medium"]],
		["1.0.0", "2.0.0", [1, 0, 0, true, "medium"]],
		["1.0.0", "3.1.0", [2, 0, 0, true, "high"]],
		["1.0.0", "4.0.0", [3, 0, 0, true, "critical"]],
		["^17.0.2", "19.3.0", [2, 0, 0, true, "high"]],
		["2.0.0", "1.0.0", [0, 0, 0, false, "none"]],
	] as const)("%j -> %j", (current, latest, expected) => {
		const [
			majorsBehind,
			minorsBehind,
			patchesBehind,
			hasBreakingChanges,
			urgency,
		] = expected;
		expect(calculateVersionDiff(current, latest)).toEqual({
			majorsBehind,
			minorsBehind,
			patchesBehind,
			hasBreakingChanges,
			urgency,
		});
	});

	it.each([
		["1.0.0", "1.0.0"],
		["*", "1.0.0"],
		["1.0.0", "unknown"],
		["garbage", "1.0.0"],
	])("returns undefined for %j vs %j", (current, latest) => {
		expect(calculateVersionDiff(current, latest)).toBeUndefined();
	});
});

describe("pip requirements (PEP 440)", () => {
	// [raw requirement, displayVersion]
	it.each([
		["==2.28.0", "2.28.0"],
		[">=3.0", "3.0"],
		[">=1.26,<2", "1.26"],
		["<=1.0", "1.0"],
		["~=1.4.2", "1.4.2"],
		["!=1.5", "1.5"],
		[">3", "3"],
		["<4", "4"],
		["<4,>=3", "4"],
		[">=", "latest"],
		["", "latest"],
		["==1.2.*", "1.2.*"],
		// Free text is never echoed.
		["===https://example.org/x", "unknown"],
		["==https://example.org/x", "unknown"],
		["===foo", "unknown"],
	])("display of %j is %j", (requirement, expected) => {
		expect(displayVersion("pip", requirement)).toBe(expected);
	});

	it.each([
		["==2.28.0", "2.28.0", "up-to-date"],
		[">=3.0", "3.1.0", "up-to-date"],
		["<4,>=3", "3.9", "up-to-date"],
		["<4,>=3", "4.0", "outdated"],
		["!=1.0", "1.0", "outdated"],
		[">=1,!=2.0,<3", "2.0", "outdated"],
		["~=1.4.2", "1.5", "outdated"],
		["==1.2.*", "1.2.4", "up-to-date"],
		["==1!2.0", "1!2.0.0", "up-to-date"],
		[">=1.0rc1", "1.0rc2", "up-to-date"],
		["==1.0", "1.0.post1", "outdated"],
		[">=", "3.0", "error"],
		["==1", "unknown", "error"],
		[">=3.0", "3.0", "up-to-date"],
		["", "9.9.9", "up-to-date"],
		// Arbitrary equality with free text is not a version constraint.
		["===https://example.org/x", "1.0", "error"],
		["===foo", "1.0", "error"],
		[">=1 <2", "1.5", "error"],
		[">=1,<https://example.org/x", "1.5", "error"],
	])("%j vs latest %j -> %s", (requirement, latest, status) => {
		expect(classifyRequirement("pip", requirement, latest)).toMatchObject({
			status,
		});
	});

	it("reports a version diff only when outdated", () => {
		expect(
			classifyRequirement("pip", "<4,>=3", "4.0.0").versionDiff,
		).toBeUndefined();
		expect(classifyRequirement("pip", "==3.0", "4.0.0")).toEqual({
			displayVersion: "3.0",
			status: "outdated",
			versionDiff: {
				majorsBehind: 1,
				minorsBehind: 0,
				patchesBehind: 0,
				hasBreakingChanges: true,
				urgency: "medium",
			},
		});
		expect(classifyRequirement("pip", "", "4.0.0").versionDiff).toBeUndefined();
	});
});

describe("pipSpecifier", () => {
	it.each([
		["==2.28.0", "==2.28.0"],
		[">=1,<2,!=1.5", ">=1,<2,!=1.5"],
		[">= 3.0, < 4", ">=3.0,<4"],
		["<3,>=2", "<3,>=2"],
		["~=1.4.2", "~=1.4.2"],
		["==1.2.*", "==1.2.*"],
		["!=2.33.0", "!=2.33.0"],
		["===2.0", "===2.0"],
		["==2.0+cu118", "==2.0+cu118"],
		["2.28.0", "==2.28.0"],
	])("keeps %j as %j", (requirement, expected) => {
		expect(pipSpecifier(requirement)).toBe(expected);
	});

	it.each([
		"",
		"url",
		">=",
		">=1 <2",
		">=1#x",
		">=1.*",
		"===1.0.*",
		"===foo",
		"===https://example.org/x",
		"==https://example.org/x",
		">=1,<https://example.org/x",
	])("omits %j", (requirement) => {
		expect(pipSpecifier(requirement)).toBeUndefined();
	});

	it.each([
		[">=2,<3", "3.2.0"],
		["!=2.33.0", "2.33.0"],
		["~=1.4", "2.0"],
		["==1.2.*", "1.3.0"],
		[">=1,!=2.0,<3", "2.0"],
	])(
		"reports %j vs %j as outdated without a version diff",
		(requirement, latest) => {
			expect(classifyRequirement("pip", requirement, latest)).toMatchObject({
				status: "outdated",
				versionDiff: undefined,
			});
		},
	);
});

describe("npm/pub requirements keep the raw string", () => {
	it.each(["npm", "pub"] as const)("%s", (ecosystem) => {
		expect(classifyRequirement(ecosystem, "^4.0.0", "5.0.0")).toMatchObject({
			displayVersion: "^4.0.0",
			status: "outdated",
		});
		expect(displayVersion(ecosystem, "")).toBe("");
	});
});
