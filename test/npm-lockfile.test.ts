import { describe, expect, it } from "vitest";
import { npmLockedVersions, npmLockTarget } from "@/lib/npm-lockfile";

const lockV3 = (
	declared: Record<string, string>,
	entries: Record<string, unknown>,
	lockfileVersion: unknown = 3,
) =>
	JSON.stringify({
		lockfileVersion,
		packages: { "": { dependencies: declared }, ...entries },
	});

describe("npmLockedVersions", () => {
	it("matches direct and scoped entries in v2 and v3 lockfiles", () => {
		const deps = { a: "^1.0.0", "@s/b": "~2.1.0" };
		const entries = {
			"node_modules/a": { version: "1.4.0", resolved: "https://x.test/a.tgz" },
			"node_modules/@s/b": { version: "2.1.3" },
		};
		for (const version of [2, 3]) {
			expect(npmLockedVersions(lockV3(deps, entries, version), deps)).toEqual({
				a: "1.4.0",
				"@s/b": "2.1.3",
			});
		}
	});

	it("reads top-level v1 dependencies", () => {
		const content = JSON.stringify({
			lockfileVersion: 1,
			dependencies: {
				a: { version: "1.2.0" },
				b: { version: "npm:c@1.0.0" },
				d: { version: "file:../d" },
			},
		});
		expect(
			npmLockedVersions(content, { a: "^1.0.0", b: "^1.0.0", d: "^1.0.0" }),
		).toEqual({ a: "1.2.0" });
	});

	it("merges root declarations with the manifest precedence", () => {
		const content = JSON.stringify({
			lockfileVersion: 3,
			packages: {
				"": {
					dependencies: { a: "^1.0.0" },
					devDependencies: { a: "^1.2.0" },
					peerDependencies: { a: "^1.0.0", b: "^2.0.0" },
				},
				"node_modules/a": { version: "1.2.5" },
				"node_modules/b": { version: "2.1.0" },
			},
		});
		expect(npmLockedVersions(content, { a: "^1.2.0" })).toEqual({
			a: "1.2.5",
		});
		expect(npmLockedVersions(content, { a: "^1.0.0" })).toEqual({});
		expect(npmLockedVersions(content, { b: "^2.0.0" })).toEqual({
			b: "2.1.0",
		});
	});

	it("keeps stale, mismatched, aliased, linked and non-semver entries unknown", () => {
		const deps = {
			stale: "^2.0.0",
			mismatch: "^1.0.0",
			alias: "^1.0.0",
			npmAlias: "npm:other@^1.0.0",
			linked: "^1.0.0",
			git: "github:o/r",
			tag: "latest",
			badVersion: "^1.0.0",
			nestedOnly: "^1.0.0",
			missing: "^1.0.0",
		};
		const content = lockV3(
			{ ...deps, mismatch: "^1.1.0" },
			{
				"node_modules/stale": { version: "1.9.0" },
				"node_modules/mismatch": { version: "1.1.0" },
				"node_modules/alias": { name: "other", version: "1.0.0" },
				"node_modules/npmAlias": { name: "other", version: "1.0.0" },
				"node_modules/linked": { link: true, version: "1.0.0" },
				"node_modules/git": { version: "1.0.0" },
				"node_modules/tag": { version: "1.0.0" },
				"node_modules/badVersion": { version: "v1.0.0" },
				"node_modules/x/node_modules/nestedOnly": { version: "1.0.0" },
			},
		);
		expect(npmLockedVersions(content, deps)).toEqual({});
	});

	it("ignores malformed lockfiles without throwing", () => {
		const deps = { a: "^1.0.0" };
		const entries = { "node_modules/a": { version: "1.0.0" } };
		for (const content of [
			"{",
			"[]",
			"null",
			lockV3(deps, entries, 4),
			lockV3(deps, entries, "3"),
			JSON.stringify({ lockfileVersion: 3, packages: entries }),
			JSON.stringify({ lockfileVersion: 2, packages: [] }),
		]) {
			expect(npmLockedVersions(content, deps)).toEqual({});
		}
	});

	it("does not resolve inherited keys", () => {
		const content = lockV3({}, {});
		expect(npmLockedVersions(content, { constructor: "^1.0.0" })).toEqual({});
	});
});

describe("npmLockTarget", () => {
	const info = {
		latestVersion: "2.0.0",
		versions: ["2.0.0", "1.3.0-beta.1", "1.2.0", "1.1.0", "1.0.0"],
		deprecatedVersions: { "1.1.0": "bug" } as Record<string, string | true>,
	};

	it("returns the highest stable release in range and the locked notice", () => {
		expect(npmLockTarget("^1.0.0", "1.1.0", info)).toEqual({
			latestWithinRange: "1.2.0",
			lockedDeprecated: "bug",
		});
	});

	it("never reports a downgrade", () => {
		expect(npmLockTarget("^1.0.0", "1.5.0", info)).toEqual({
			latestWithinRange: "1.5.0",
		});
	});

	it("omits what the registry data cannot tell", () => {
		expect(
			npmLockTarget("^1.0.0", "1.0.0", { latestVersion: "1.0.0" }),
		).toEqual({});
		expect(npmLockTarget("^3.0.0", "3.0.0", info)).toEqual({});
	});

	it("skips deprecated targets and omits a target when only downgrades remain", () => {
		const registry = {
			...info,
			deprecatedVersions: { "1.2.0": "broken", "1.1.0": true } as const,
		};
		expect(npmLockTarget("^1.0.0", "1.0.0", registry)).toEqual({
			latestWithinRange: "1.0.0",
		});
		expect(npmLockTarget("^1.0.0", "1.1.0", registry)).toEqual({
			lockedDeprecated: true,
		});
	});
});
