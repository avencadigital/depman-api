import { beforeEach, describe, expect, it, vi } from "vitest";
import { CacheService } from "@/lib/cache-service";
import { cargoLockedVersions } from "@/lib/cargo";
import { parseManifest } from "@/lib/parsers";
import { cargoRequirement, cargoSatisfies } from "@/lib/version-utils";
import { postAnalyze, request } from "./helpers";

const source = "registry+https://github.com/rust-lang/crates.io-index";
const content = `
[package]
name = "example-app"
version = "0.1.0"

[dependencies]
serde_alias = { package = "serde", version = "1", features = ["derive"] }
internal = { version = "1", registry = "private" }
relative = { version = "1", path = "../../private-dir" }
remote = { version = "1", git = "https://example.com/private-repo" }
inherited.workspace = true

[dev-dependencies.serde]
version = "=2.0.0"

[target.'cfg(unix)'.build-dependencies]
serde = "1.0"
`;
const lock = `
version = 4

[[package]]
name = "example-app"
version = "0.1.0"
dependencies = ["serde 1.0.0", "serde 2.0.0"]

[[package]]
name = "serde"
version = "1.0.0"
source = "${source}"

[[package]]
name = "serde"
version = "2.0.0"
source = "${source}"
`;

const releases = [
	{ vers: "1.0.0", yanked: true },
	{ vers: "1.1.0", yanked: false },
	{ vers: "1.2.0", yanked: true },
	{ vers: "1.3.0-beta.1", yanked: false },
	{ vers: "2.0.0", yanked: false },
	{ vers: "3.0.0", yanked: true },
];
const sparse = "https://index.crates.io/se/rd/serde";
const api = "https://crates.io/api/v1/crates/serde";
const fetchRegistry = vi.fn(async (input: string, _init?: RequestInit) => {
	if (input === sparse) {
		return new Response(
			releases
				.map((release) => JSON.stringify({ name: "serde", ...release }))
				.join("\n"),
		);
	}
	if (input === api) {
		return Response.json({
			crate: {
				description: "Serialization",
				repository: "https://github.com/serde-rs/serde",
			},
			versions: releases.map(({ vers, yanked }) => ({
				num: vers,
				yanked,
				license: "MIT",
			})),
		});
	}
	return new Response(null, { status: 404 });
});

beforeEach(() => {
	CacheService.getInstance().clear();
	fetchRegistry.mockClear();
	vi.stubGlobal("fetch", fetchRegistry);
});

describe("Cargo version requirements", () => {
	it.each([
		["1.2.3", "1.9.0", true],
		["1.2.3", "2.0.0", false],
		["0.2", "0.2.7", true],
		["0.2", "0.3.0", false],
		["0.0.3", "0.0.4", false],
		["0.0", "0.0.4", true],
		["0", "0.9.4", true],
		["~1.2", "1.2.9", true],
		["~1.2", "1.9.0", false],
		["1.*", "1.9.0", true],
		["1.2.x", "1.3.0", false],
		["> 1.2, <= 2", "2.6.0", true],
		["> 1.2, <= 2", "1.2.9", false],
		["=1.2", "1.2.9", true],
		[">=1.2.3-beta.1, <2", "1.2.3-beta.4", true],
		[">=1.2.3-beta.1, <2", "1.3.0-beta.4", false],
		["=1.2.3+foo", "1.2.3+bar", true],
		["*", "1.2.3-alpha.1", false],
	])("%s against %s matches %s", (requirement, version, expected) => {
		expect(cargoSatisfies(version, requirement)).toBe(expected);
	});

	it.each([
		"",
		"v1.0.0",
		"1 || 2",
		"1.2 3",
		"1.0.0 - 2.0",
		">1,",
		"01",
		"1.0-beta",
	])("rejects invalid Cargo requirement %j", (requirement) =>
		expect(cargoRequirement(requirement)).toBeUndefined(),
	);
});

describe("Cargo.toml and Cargo.lock", () => {
	it("detects TOML and keeps declarations separate", () => {
		const manifest = parseManifest(content);
		expect(manifest.packageManager).toBe("cargo");
		expect(manifest.dependencies).toEqual([
			{
				name: "serde",
				alias: "serde_alias",
				dependencyKind: "normal",
				requirement: "1",
			},
			{
				name: "internal",
				dependencyKind: "normal",
				error: "Cargo dependencies from custom registries are not supported",
			},
			{
				name: "relative",
				dependencyKind: "normal",
				error: "Cargo path dependencies are not supported",
			},
			{
				name: "remote",
				dependencyKind: "normal",
				error: "Cargo Git dependencies are not supported",
			},
			{
				name: "inherited",
				dependencyKind: "normal",
				error: "Inherited Cargo workspace dependencies are not supported",
			},
			{ name: "serde", dependencyKind: "dev", requirement: "=2.0.0" },
			{
				name: "serde",
				dependencyKind: "build",
				target: "cfg(unix)",
				requirement: "1.0",
			},
		]);
		expect(() => parseManifest("[dependencies]\nfoo={", "Cargo.toml")).toThrow(
			"Invalid Cargo.toml",
		);
		expect(parseManifest("[workspace]\nmembers = []").dependencies).toEqual([]);
		expect(
			parseManifest("name: app\ndependencies:\n  foo: ^1.0.0").packageManager,
		).toBe("pub");
	});

	it("only trusts compatible and unambiguous direct crates.io edges", () => {
		const manifest = parseManifest(content, "Cargo.toml");
		if (manifest.packageManager !== "cargo")
			throw new Error("Expected Cargo input");
		expect([...cargoLockedVersions(lock, manifest).values()]).toEqual([
			"1.0.0",
			"2.0.0",
			"1.0.0",
		]);
		expect(
			cargoLockedVersions(
				lock.replaceAll(source, "sparse+https://index.crates.io/"),
				manifest,
			).size,
		).toBe(3);
		for (const invalid of [
			lock.replace(
				'dependencies = ["serde 1.0.0", "serde 2.0.0"]',
				'dependencies = ["serde"]',
			),
			lock.replace(
				'dependencies = ["serde 1.0.0", "serde 2.0.0"]',
				"dependencies = []",
			),
			lock.replaceAll(source, "registry+https://registry.example.com"),
			lock.replace('name = "example-app"', 'name = "different-app"'),
			lock.replace("version = 4", "version = 9"),
			"invalid toml",
		]) {
			expect(cargoLockedVersions(invalid, manifest).size).toBe(0);
		}
	});

	it.each(["package", "target", "dependencies", "workspace"])(
		"does not mistake a pip requirement named %s for Cargo TOML",
		(name) =>
			expect(parseManifest(`${name}==1.0\n`)).toEqual({
				packageManager: "pip",
				dependencies: { [name]: "==1.0" },
			}),
	);

	it("distinguishes virtual workspace definitions and inherited dependencies", () => {
		const manifest = parseManifest(
			'[workspace.dependencies]\nserde_alias = { version = "1", package = "serde" }\n[dependencies]\ninherited.workspace = true',
		);
		if (manifest.packageManager !== "cargo")
			throw new Error("Expected Cargo input");
		expect(manifest.dependencies).toEqual([
			{
				name: "inherited",
				dependencyKind: "normal",
				error: "Inherited Cargo workspace dependencies are not supported",
			},
			{
				name: "serde",
				alias: "serde_alias",
				dependencyKind: "workspace",
				requirement: "1",
			},
		]);
		expect(cargoLockedVersions(lock, manifest).size).toBe(0);
	});

	it("only applies patches that override the crates.io package", () => {
		const base =
			'[dependencies]\nserde_alias = { package = "serde", version = "1" }\n';
		expect(
			parseManifest(
				base +
					'[patch."https://internal.example/index"]\nserde = { path = "local" }',
			).dependencies,
		).toMatchObject([{ name: "serde", requirement: "1" }]);
		expect(
			parseManifest(
				base +
					'[patch.crates-io]\nreplacement = { package = "serde", path = "local" }',
			).dependencies,
		).toMatchObject([
			{
				name: "serde",
				error:
					"Cargo dependencies with a patch or replacement are not supported",
			},
		]);
	});

	it("leaves ambiguous aliases and workspace definitions unlocked", () => {
		const manifest =
			parseManifest(`${content.replace('version = "1", features', 'version = "*", features')}
[workspace.dependencies]
workspace_alias = { package = "serde", version = "1" }
`);
		if (manifest.packageManager !== "cargo")
			throw new Error("Expected Cargo input");
		const versions = cargoLockedVersions(lock, manifest);
		for (const dependency of manifest.dependencies) {
			if (dependency.alias) expect(versions.has(dependency)).toBe(false);
		}
		expect([...versions.values()]).toEqual(["2.0.0", "1.0.0"]);
	});

	it("uses only crates.io and omits ineligible releases in REST analysis", async () => {
		const payload = {
			content,
			fileName: "Cargo.toml",
			lockfile: { fileName: "Cargo.lock", content: lock },
		};
		const response = await postAnalyze(JSON.stringify(payload));
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.summary).toEqual({
			total: 7,
			upToDate: 1,
			outdated: 2,
			errors: 4,
			deprecated: 0,
		});
		expect(body.packages[0]).toMatchObject({
			name: "serde",
			alias: "serde_alias",
			dependencyKind: "normal",
			packageManager: "cargo",
			declaredRange: "1",
			lockedVersion: "1.0.0",
			lockedYanked: true,
			latestWithinRange: "1.1.0",
			latestVersion: "2.0.0",
			status: "outdated",
		});
		expect(body.packages[5]).not.toHaveProperty("lockedYanked");
		expect(JSON.stringify(body)).not.toMatch(
			/private-dir|private-repo|registry\.example|security/,
		);
		await postAnalyze(JSON.stringify(payload));
		expect(fetchRegistry.mock.calls.map(([url]) => url)).toEqual([sparse]);
	});

	it("does not infer a yank from a missing release or ambiguous lock", async () => {
		const absentRelease = lock.replaceAll("1.0.0", "1.0.8");
		const missing = await postAnalyze(
			JSON.stringify({
				content,
				lockfile: { fileName: "Cargo.lock", content: absentRelease },
			}),
		);
		const missingBody = await missing.json();
		expect(missingBody.packages[0]).toMatchObject({ lockedVersion: "1.0.8" });
		expect(missingBody.packages[0]).not.toHaveProperty("lockedYanked");
		const ambiguous = await postAnalyze(
			JSON.stringify({
				content,
				lockfile: {
					fileName: "Cargo.lock",
					content: lock.replace(
						'dependencies = ["serde 1.0.0", "serde 2.0.0"]',
						'dependencies = ["serde"]',
					),
				},
			}),
		);
		const ambiguousBody = await ambiguous.json();
		expect(ambiguousBody.packages[0]).not.toHaveProperty("lockedVersion");
		expect(ambiguousBody.packages[0]).not.toHaveProperty("lockedYanked");
	});

	it("accepts crates.io as a lookup alias and sends the registry User-Agent", async () => {
		const response = await request("/api/package/crates.io/serde?current=1");
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			name: "serde",
			registry: "cargo",
			latestVersion: "2.0.0",
			status: "outdated",
			registryUrl: "https://crates.io/crates/serde",
			metadata: { license: "MIT" },
		});
		expect(fetchRegistry).toHaveBeenCalledWith(
			api,
			expect.objectContaining({
				headers: expect.objectContaining({
					"User-Agent": expect.stringContaining("Dep-Man"),
				}),
				redirect: "error",
			}),
		);
		const invalid = await request("/api/package/cargo/invalid%2Fcrate");
		expect(invalid.status).toBe(400);
		expect(fetchRegistry).toHaveBeenCalledTimes(1);
	});
});
