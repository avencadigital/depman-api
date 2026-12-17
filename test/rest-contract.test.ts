// Characterization tests for the public REST API.
//
// The Chrome and VS Code extensions consume these endpoints in production, so
// these tests pin the current behavior (status codes, bodies, headers),
// including quirks, before any refactor. A failing snapshot here means a
// client-visible change: update it only when that change is intentional.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { DELETE } from "@/app/api/[...route]/route";
import { MAX_PACKAGES_PER_ANALYSIS } from "@/lib/constants";
import {
	postAnalyze,
	registryFetch,
	registryUrlsFetched,
	request,
	resetState,
} from "./helpers";

describe("Composer manifest and package lookup", () => {
	it("checks direct packages only and ignores platform and repository declarations", async () => {
		const content = JSON.stringify({
			require: { php: "^8", "ext-json": "*", "vendor/logger": "^1.0" },
			"require-dev": { "vendor/test": "~1.2", "composer-plugin-api": "^2" },
			repositories: [{ url: "https://private.invalid" }],
		});
		const response = await postAnalyze(
			JSON.stringify({ content, fileName: "composer.json" }),
		);
		expect(await response.json()).toMatchObject({
			packages: [
				{
					name: "vendor/logger",
					packageManager: "composer",
					currentVersion: "^1.0",
					latestVersion: "2.4.1",
					status: "outdated",
				},
				{
					name: "vendor/test",
					packageManager: "composer",
					status: "up-to-date",
				},
			],
			summary: { total: 2, upToDate: 1, outdated: 1 },
		});
		expect(registryUrlsFetched()).toEqual([
			"https://repo.packagist.org/p2/vendor/logger.json",
			"https://repo.packagist.org/p2/vendor/test.json",
		]);
	});

	it.each([
		["~2.1", "up-to-date"],
		["~2.1.0", "outdated"],
		["2.4", "outdated"],
		["^1 || ^2", "up-to-date"],
		[">=2, <3, !=2.4.1", "outdated"],
		["2.*", "up-to-date"],
		["dev-main", "error"],
	])("interprets Composer constraint %s", async (constraint, status) => {
		const response = await request(
			"/api/package/packagist/vendor%2Flogger?current=" +
				encodeURIComponent(constraint),
		);
		expect(await response.json()).toMatchObject({
			registry: "composer",
			registryUrl: "https://packagist.org/packages/vendor/logger",
			status,
		});
	});
});

beforeAll(() => {
	vi.stubEnv("CLIENT_IP_HEADER", "x-forwarded-for");
	vi.stubGlobal("fetch", registryFetch);
});
afterAll(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});
beforeEach(() => {
	resetState();
});

async function snapshotOf(res: Response) {
	const text = await res.text();
	let body: unknown = text;
	try {
		body = JSON.parse(text);
	} catch {}
	return {
		status: res.status,
		contentType: res.headers.get("content-type"),
		cacheControl: res.headers.get("cache-control"),
		body,
	};
}

const packageJson = JSON.stringify({
	name: "demo",
	dependencies: {
		hono: "^4.0.0",
		react: "~18.2.0",
		request: "2.88.2",
	},
	devDependencies: { "@types/node": "24.0.0" },
});

describe("GET /api/health", () => {
	it("returns status, version, uptime and cache stats", async () => {
		const res = await request("/api/health");
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toEqual({
			message: "Good!",
			status: "ok",
			version: "0.3.0",
			uptime: expect.any(Number),
			cache: {
				totalEntries: expect.any(Number),
				validEntries: expect.any(Number),
				expiredEntries: expect.any(Number),
				errorEntries: expect.any(Number),
				successEntries: expect.any(Number),
				maxSize: 500,
			},
		});
	});
});

describe("GET /api/analyze-packages", () => {
	it("returns the API description document", async () => {
		expect(
			await snapshotOf(await request("/api/analyze-packages")),
		).toMatchSnapshot();
	});
});

describe("POST /api/analyze-packages", () => {
	it("analyzes literal NuGet requirements and shares the case-insensitive registry cache", async () => {
		const response = await postAnalyze(
			JSON.stringify({
				fileName: "Demo.csproj",
				content:
					'<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Demo.Package"><Version>[1.0,2.0)</Version></PackageReference></ItemGroup></Project>',
			}),
		);
		expect(await response.json()).toMatchObject({
			packages: [
				{
					name: "Demo.Package",
					packageManager: "nuget",
					currentVersion: "[1.0,2.0)",
					declaredRange: "[1.0,2.0)",
					latestVersion: "1.2.0.4",
					status: "up-to-date",
				},
			],
		});
		const lookup = await request(
			"/api/package/nuget/DEMO.PACKAGE?current=%5B2.0.0-alpha.2%5D",
		);
		expect(await lookup.json()).toMatchObject({
			registry: "nuget",
			latestVersion: "2.0.0-alpha.10",
			status: "outdated",
		});
		const futurePin = await request(
			"/api/package/nuget/DEMO.PACKAGE?current=%5B99.0%5D",
		);
		expect(await futurePin.json()).toMatchObject({
			registry: "nuget",
			latestVersion: "1.2.0.4",
			status: "error",
		});
		expect(registryUrlsFetched()).toEqual([
			"https://azuresearch-usnc.nuget.org/autocomplete?id=demo.package&prerelease=true&semVerLevel=2.0.0",
		]);
		expect((await request("/api/package/nuget/Missing.Package")).status).toBe(
			404,
		);
	});

	it.each([
		'<ItemGroup><PackageReference Include="Demo.Package" /></ItemGroup>',
		'<ItemGroup><PackageReference Include="Demo.Package" Version="$(MyVersion)" /></ItemGroup>',
		'<ItemGroup><PackageReference Include="Demo.Package" VersionOverride="1.0.0" /></ItemGroup>',
		'<ItemGroup Condition="ignored"><PackageReference Include="Demo.Package" Version="1.0.0" /></ItemGroup>',
		'<ItemGroup><PackageReference Include="Demo.Package"><Version Condition="ignored">1.0.0</Version></PackageReference></ItemGroup>',
		'<ItemGroup><PackageReference Include="Demo.Package" Version="1.0.0" /><PackageReference Update="Demo.Package" Version="2.0.0" /></ItemGroup>',
		'<Import Project="inherited.props"/><ItemGroup><PackageReference Include="Demo.Package" Version="1.0.0" /></ItemGroup>',
		'<PropertyGroup><RestoreSources>https://private.invalid/token</RestoreSources></PropertyGroup><ItemGroup><PackageReference Include="Demo.Package" Version="1.0.0" /></ItemGroup>',
		'<PropertyGroup><restoresources>https://private.invalid/token</restoresources></PropertyGroup><ItemGroup><PackageReference Include="Demo.Package" Version="1.0.0" /></ItemGroup>',
		'<PropertyGroup><ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally></PropertyGroup><ItemGroup><PackageReference Include="Demo.Package" Version="1.0.0" /></ItemGroup>',
	])("skips NuGet references requiring context: %s", async (body) => {
		const response = await postAnalyze(
			JSON.stringify({
				fileName: "Demo.csproj",
				content: `<Project>${body}</Project>`,
			}),
		);
		const result = await response.json();
		expect(result).toMatchObject({
			packages: [{ status: "error", latestVersion: "unknown" }],
			summary: { errors: 1 },
		});
		expect(JSON.stringify(result)).not.toContain("private.invalid");
		expect(registryUrlsFetched()).toEqual([]);
	});

	it("rejects NuGet DTD and malformed XML without a registry call", async () => {
		for (const content of [
			'<!DOCTYPE Project [<!ENTITY input SYSTEM "https://private.invalid">]><Project>&input;</Project>',
			'<Project><ItemGroup><PackageReference Include="Demo.Package" Version="1.0.0" /></Project>',
		]) {
			const response = await postAnalyze(
				JSON.stringify({ fileName: "Demo.csproj", content }),
			);
			expect(response.status).toBe(400);
		}
		expect(registryUrlsFetched()).toEqual([]);
	});

	it("analyzes GitHub workflow steps and looks up the same numeric tag family", async () => {
		const response = await postAnalyze(
			JSON.stringify({
				fileName: ".github/workflows/produção 1.yml",
				content:
					"jobs:\n  build:\n    steps:\n      - uses: Example/Test-Action@v1\n      - uses: ./local\n      - uses: example/private@main",
			}),
		);
		expect(await response.json()).toMatchObject({
			packages: [
				{
					name: "example/test-action",
					packageManager: "github-actions",
					currentVersion: "v1",
					latestVersion: "v2",
					status: "outdated",
				},
			],
			summary: { total: 1 },
		});
		const lookup = await request(
			"/api/package/github-actions/example%2Ftest-action?current=v1.0.0",
		);
		expect(await lookup.json()).toMatchObject({
			registry: "github-actions",
			latestVersion: "v2.0.0",
		});
		expect(
			registryUrlsFetched().every((url) =>
				url.includes("/example/test-action/"),
			),
		).toBe(true);
	});
	it.each([
		["major-only", "v3"],
		["minor-only", "v2.10"],
	])(
		"looks up a GitHub Action with %s tags with an omitted or empty current tag",
		async (repo, latestVersion) => {
			for (const query of ["", "?current="]) {
				const lookup = await request(
					`/api/package/github-actions/example%2F${repo}${query}`,
				);
				expect(lookup.status).toBe(200);
				const body = await lookup.json();
				expect(body).toMatchObject({
					registry: "github-actions",
					latestVersion,
				});
				expect(body).not.toHaveProperty("currentVersion");
				expect(body).not.toHaveProperty("status");
			}
		},
	);
	it("reports incomplete GitHub tag pagination as an upstream error", async () => {
		const response = await request(
			"/api/package/github-actions/example%2Fpaginated?current=v1",
		);
		expect(response.status).toBe(502);
		expect(await response.json()).toMatchObject({
			error: "GitHub Actions registry lookup failed",
		});
		expect(registryUrlsFetched()).toHaveLength(3);
	});
	it("checks Dockerfile stages and compares only tags of the same precision and variant", async () => {
		const response = await postAnalyze(
			JSON.stringify({
				fileName: "Dockerfile.dev",
				content: [
					"FROM alpine:3.20 AS base",
					"FROM base AS final",
					"FROM alpine:3.20.0 AS patch",
					"FROM alpine:latest AS floating",
					"FROM internal.example.com/secure:1.0",
					"FROM alpine@sha256:1234567890abcdef",
					"FROM $BASE_IMAGE",
				].join("\n"),
			}),
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			packages: [
				{
					name: "library/alpine",
					alias: "base",
					latestVersion: "3.21",
					status: "outdated",
				},
				{
					name: "library/alpine",
					alias: "patch",
					latestVersion: "3.22.0",
					status: "outdated",
				},
				{
					name: "library/alpine",
					alias: "floating",
					latestVersion: "unknown",
					status: "error",
				},
			],
			summary: { total: 3, outdated: 2, errors: 1 },
		});
		expect(registryUrlsFetched()).toEqual([
			"https://hub.docker.com/v2/namespaces/library/repositories/alpine/tags?page_size=100&page=1",
		]);
		const lookup = await request("/api/package/dockerhub/alpine?current=3.20");
		expect(lookup.status).toBe(200);
		expect(await lookup.json()).toMatchObject({
			registry: "docker",
			name: "library/alpine",
			registryUrl: "https://hub.docker.com/_/alpine",
			latestVersion: "3.21",
			status: "outdated",
		});
		const privateLookup = await request(
			"/api/package/docker/private.example%2Fapp",
		);
		const floatingLookup = await request(
			"/api/package/docker/alpine?current=latest",
		);
		expect(privateLookup.status).toBe(400);
		expect(floatingLookup.status).toBe(400);
		expect(registryUrlsFetched()).toHaveLength(1);
	});

	it("counts named direct requirements without returning or fetching URLs", async () => {
		const response = await postAnalyze(
			JSON.stringify({ content: "demo @ https://example.org/pkg.whl" }),
		);
		const result = await response.json();
		expect(result).toMatchObject({
			packages: [
				{
					name: "demo",
					currentVersion: "url",
					status: "error",
					latestVersion: "unknown",
					error: "Direct URL dependencies are not supported",
				},
			],
			summary: { total: 1, errors: 1 },
		});
		expect(JSON.stringify(result)).not.toContain("example.org");
		expect(registryFetch).not.toHaveBeenCalled();
	});

	it("keeps http-prefixed names and splits pip constraints at the first operator", async () => {
		const response = await postAnalyze(
			JSON.stringify({
				fileName: "requirements.txt",
				content: "httpx==0.28.1\nrequests<3,>=2",
			}),
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			packages: [
				{ name: "httpx", currentVersion: "0.28.1" },
				{ name: "requests", latestVersion: "2.33.0" },
			],
			summary: { total: 2 },
		});
		expect(registryUrlsFetched()).toEqual([
			"https://pypi.org/pypi/httpx/json",
			"https://pypi.org/pypi/requests/json",
		]);
	});

	it("returns the full pip specifier as declaredRange without markers or options", async () => {
		const response = await postAnalyze(
			JSON.stringify({
				fileName: "requirements.txt",
				content: [
					'requests[socks]<3,>=2 ; python_version > "3.8"  # pinned',
					"flask >= 2, < 3, != 2.5 --hash=sha256:abc",
				].join("\n"),
			}),
		);
		const result = await response.json();
		expect(result).toMatchObject({
			packages: [
				{
					name: "requests",
					currentVersion: "3",
					declaredRange: "<3,>=2",
					latestVersion: "2.33.0",
					status: "up-to-date",
				},
				{
					name: "flask",
					currentVersion: "2",
					declaredRange: ">=2,<3,!=2.5",
					latestVersion: "3.2.0",
					status: "outdated",
				},
			],
			summary: { total: 2, upToDate: 1, outdated: 1 },
		});
		// A range boundary is not an installed version.
		expect(result.packages[1]).not.toHaveProperty("versionDiff");
		expect(JSON.stringify(result)).not.toMatch(/python_version|sha256|socks/);
	});

	it("keeps free-text pip specifiers out of the response", async () => {
		const response = await postAnalyze(
			JSON.stringify({
				fileName: "requirements.txt",
				content: [
					"foo===https://example.org/x",
					"bar==https://example.org/y",
					"requests!=2.33.0",
				].join("\n"),
			}),
		);
		const result = await response.json();
		expect(result).toMatchObject({
			packages: [
				{ name: "foo", currentVersion: "unknown", status: "error" },
				{ name: "bar", currentVersion: "unknown", status: "error" },
				{
					name: "requests",
					currentVersion: "2.33.0",
					declaredRange: "!=2.33.0",
					status: "outdated",
				},
			],
			summary: { total: 3, errors: 2, outdated: 1 },
		});
		expect(result.packages[0]).not.toHaveProperty("declaredRange");
		expect(result.packages[1]).not.toHaveProperty("declaredRange");
		expect(result.packages[2]).not.toHaveProperty("versionDiff");
		expect(JSON.stringify(result)).not.toContain("example.org");
	});

	it("skips registry calls for cancelled requests", async () => {
		const response = await request("/api/analyze-packages", {
			method: "POST",
			signal: AbortSignal.abort(),
			body: JSON.stringify({ content: "requests==2.0" }),
		});
		expect(await response.json()).toMatchObject({
			packages: [{ name: "requests", error: "Request aborted" }],
		});
		expect(registryFetch).not.toHaveBeenCalled();
	});

	describe("package-lock.json evidence", () => {
		const manifest = JSON.stringify({
			dependencies: {
				"lock-demo": "^1.0.0",
				"@scope/locked": "^1.0.0",
				request: "2.88.2",
				hono: "^4.0.0",
			},
		});
		// Reduced lockfile: hono has no entry, so it stays unknown.
		const lockContent = JSON.stringify({
			lockfileVersion: 3,
			packages: {
				"": {
					dependencies: {
						"lock-demo": "^1.0.0",
						"@scope/locked": "^1.0.0",
						request: "2.88.2",
						hono: "^4.0.0",
					},
				},
				"node_modules/lock-demo": {
					version: "1.1.0",
					resolved: "https://lockfile-host.invalid/lock-demo.tgz",
				},
				"node_modules/@scope/locked": { version: "1.0.1" },
				"node_modules/request": { version: "2.88.2" },
			},
		});
		const analyze = async (lockfile?: unknown) => {
			const res = await postAnalyze(
				JSON.stringify({
					content: manifest,
					fileName: "package.json",
					lockfile,
				}),
			);
			return { status: res.status, body: await res.json() };
		};

		it("adds locked versions, in-range targets and locked notices", async () => {
			const plain = await analyze();
			const plainUrls = registryUrlsFetched();
			resetState();
			const { status, body } = await analyze({
				fileName: "package-lock.json",
				content: lockContent,
			});
			expect(status).toBe(200);
			expect(registryUrlsFetched()).toEqual(plainUrls);
			expect(JSON.stringify(body)).not.toContain("lockfile-host");

			const [demo, scoped, requestPkg, hono] = body.packages;
			expect(demo).toMatchObject({
				currentVersion: plain.body.packages[0].currentVersion,
				status: plain.body.packages[0].status,
				lockedVersion: "1.1.0",
				latestWithinRange: "1.2.0",
				lockedDeprecated: "1.1.0 has a bug",
			});
			expect(scoped).toMatchObject({
				lockedVersion: "1.0.1",
				latestWithinRange: "1.0.1",
			});
			expect(scoped).not.toHaveProperty("lockedDeprecated");
			expect(requestPkg).toMatchObject({
				lockedVersion: "2.88.2",
				lockedDeprecated: "request has been deprecated",
			});
			expect(requestPkg).not.toHaveProperty("latestWithinRange");
			expect(hono).not.toHaveProperty("lockedVersion");
			expect(hono).not.toHaveProperty("latestWithinRange");
			// request carries both notices but counts once.
			expect(body.summary).toEqual({ ...plain.body.summary, deprecated: 2 });
			expect(plain.body.summary.deprecated).toBe(1);
			for (const pkg of plain.body.packages) {
				expect(pkg).not.toHaveProperty("lockedVersion");
				expect(pkg).not.toHaveProperty("latestWithinRange");
				expect(pkg).not.toHaveProperty("lockedDeprecated");
			}
		});

		it("treats malformed lockfile content as unknown", async () => {
			const { status, body } = await analyze({
				fileName: "package-lock.json",
				content: "{ not json",
			});
			expect(status).toBe(200);
			expect(body.packages[0]).not.toHaveProperty("lockedVersion");
		});

		it("uses the selected pnpm importer and retains a lock on registry failure", async () => {
			const { body } = await analyze({
				fileName: "pnpm-lock.yaml",
				importer: "apps/web",
				content: `lockfileVersion: '9.0'
importers:
  apps/web:
    dependencies:
      lock-demo:
        specifier: ^1.0.0
        version: 1.1.0(react@18.0.0)
`,
			});
			expect(body.packages[0]).toMatchObject({
				lockedVersion: "1.1.0",
				latestWithinRange: "1.2.0",
				lockedDeprecated: "1.1.0 has a bug",
			});
			const missing = await postAnalyze(
				JSON.stringify({
					fileName: "package.json",
					content: JSON.stringify({ dependencies: { missing: "^1.0.0" } }),
					lockfile: {
						fileName: "yarn.lock",
						content: 'missing@^1.0.0:\n  version "1.1.0"\n',
					},
				}),
			);
			expect((await missing.json()).packages[0]).toMatchObject({
				status: "error",
				lockedVersion: "1.1.0",
			});
		});

		it("rejects a lockfile with the wrong shape", async () => {
			for (const lockfile of [
				"lock",
				null,
				{ fileName: "unknown.lock", content: lockContent },
				{ fileName: "pnpm-lock.yaml", content: lockContent, importer: 1 },
				{ fileName: "package-lock.json", content: 3 },
				{ fileName: "package-lock.json" },
			]) {
				expect(await analyze(lockfile)).toEqual({
					status: 400,
					body: { error: "Invalid lockfile" },
				});
			}
			expect(registryFetch).not.toHaveBeenCalled();
		});
	});

	describe("successful analysis", () => {
		it("analyzes a package.json", async () => {
			const res = await postAnalyze(
				JSON.stringify({ content: packageJson, fileName: "package.json" }),
			);
			expect(await snapshotOf(res)).toMatchSnapshot();
		});

		it("analyzes a package.json without fileName (auto-detect)", async () => {
			const res = await postAnalyze(JSON.stringify({ content: packageJson }));
			expect(res.status).toBe(200);
			expect((await res.json()).summary).toEqual({
				total: 4,
				upToDate: 2,
				outdated: 2,
				errors: 0,
				deprecated: 1,
			});
		});

		it("analyzes a requirements.txt", async () => {
			const content =
				"requests==2.28.0\nflask>=3.0\n# comment\nunknown-lib==1.0\n";
			const res = await postAnalyze(
				JSON.stringify({ content, fileName: "requirements.txt" }),
			);
			expect(await snapshotOf(res)).toMatchSnapshot();
		});

		it("analyzes a pubspec.yaml", async () => {
			const content = [
				"name: demo",
				"dependencies:",
				"  flutter:",
				"    sdk: flutter",
				"  provider: ^6.0.0",
				"  http: 0.13.0",
				"dev_dependencies:",
				"  missing_pkg: ^1.0.0",
				"",
			].join("\n");
			const res = await postAnalyze(
				JSON.stringify({ content, fileName: "pubspec.yaml" }),
			);
			expect(await snapshotOf(res)).toMatchSnapshot();
		});

		it("returns an empty result for a manifest without dependencies", async () => {
			const res = await postAnalyze(
				JSON.stringify({
					content: JSON.stringify({ name: "x", dependencies: {} }),
					fileName: "package.json",
				}),
			);
			expect(await snapshotOf(res)).toMatchSnapshot();
			expect(registryFetch).not.toHaveBeenCalled();
		});

		it("reports upstream failures per package without failing the request", async () => {
			const res = await postAnalyze(
				JSON.stringify({
					content: JSON.stringify({
						dependencies: { hono: "4.13.7", "broken-pkg": "1.0.0" },
					}),
					fileName: "package.json",
				}),
			);
			expect(await snapshotOf(res)).toMatchSnapshot();
		});

		it("marks invalid package names as errors without calling the registry", async () => {
			const res = await postAnalyze(
				JSON.stringify({
					content: JSON.stringify({
						dependencies: { hono: "4.13.7", "../../evil": "1.0.0" },
					}),
					fileName: "package.json",
				}),
			);
			expect(await snapshotOf(res)).toMatchSnapshot();
			expect(registryUrlsFetched()).toEqual([
				"https://registry.npmjs.org/hono",
			]);
		});
	});

	// The extensions may not send a JSON Content-Type: the current handler
	// parses the body regardless of the header. This must keep working.
	describe("Content-Type tolerance", () => {
		const body = JSON.stringify({
			content: packageJson,
			fileName: "package.json",
		});

		it.each([
			["no Content-Type header", null],
			["text/plain", "text/plain"],
			["text/plain;charset=UTF-8", "text/plain;charset=UTF-8"],
			["application/json; charset=utf-8", "application/json; charset=utf-8"],
		])("accepts %s", async (_label, contentType) => {
			const res = await postAnalyze(body, contentType);
			expect(res.status).toBe(200);
			expect((await res.json()).summary.total).toBe(4);
		});
	});

	describe("input validation", () => {
		it.each([
			["missing content", {}],
			["empty content", { content: "" }],
			["non-string content", { content: 123 }],
			["null content", { content: null }],
		])("rejects %s", async (_label, payload) => {
			expect(
				await snapshotOf(await postAnalyze(JSON.stringify(payload))),
			).toMatchSnapshot();
		});

		it.each([
			["null", null],
			["empty string", ""],
			["false", false],
			["0", 0],
		])("ignores a falsy fileName (%s)", async (_label, fileName) => {
			const res = await postAnalyze(
				JSON.stringify({ content: packageJson, fileName }),
			);
			expect(res.status).toBe(200);
		});

		it("ignores unknown extra fields", async () => {
			const res = await postAnalyze(
				JSON.stringify({
					content: packageJson,
					fileName: "package.json",
					extra: true,
				}),
			);
			expect(res.status).toBe(200);
		});

		it.each([
			["non-string fileName", { fileName: 123 }],
			["too long fileName", { fileName: `${"a".repeat(260)}.json` }],
			["disallowed extension", { fileName: "deps.exe" }],
		])("rejects %s", async (_label, extra) => {
			const res = await postAnalyze(
				JSON.stringify({ content: packageJson, ...extra }),
			);
			expect(await snapshotOf(res)).toMatchSnapshot();
		});

		it("strips path separators from fileName before checking the extension", async () => {
			const res = await postAnalyze(
				JSON.stringify({
					content: packageJson,
					fileName: "../../package.json",
				}),
			);
			expect(res.status).toBe(200);
		});

		it("rejects unparseable content", async () => {
			const res = await postAnalyze(
				JSON.stringify({
					content: "this is not a manifest {",
					fileName: "package.json",
				}),
			);
			expect(await snapshotOf(res)).toMatchSnapshot();
		});

		it("rejects valid JSON that is not a package.json", async () => {
			const res = await postAnalyze(JSON.stringify({ content: '{"foo": 1}' }));
			expect(await snapshotOf(res)).toMatchSnapshot();
		});

		it("rejects too many packages", async () => {
			const dependencies = Object.fromEntries(
				Array.from({ length: MAX_PACKAGES_PER_ANALYSIS + 1 }, (_, i) => [
					`pkg-${i}`,
					"1.0.0",
				]),
			);
			const res = await postAnalyze(
				JSON.stringify({
					content: JSON.stringify({ dependencies }),
					fileName: "package.json",
				}),
			);
			expect(await snapshotOf(res)).toMatchSnapshot();
			expect(registryFetch).not.toHaveBeenCalled();
		});

		it("rejects a Content-Length above the size limit", async () => {
			const res = await request("/api/analyze-packages", {
				method: "POST",
				body: "{}",
				headers: {
					"Content-Type": "application/json",
					"Content-Length": String(6 * 1024 * 1024),
				},
			});
			expect(await snapshotOf(res)).toMatchSnapshot();
		});
	});

	it("stops reading a chunked body without Content-Length past the size limit", async () => {
		const chunk = new TextEncoder().encode("a".repeat(1024 * 1024));
		let chunksRead = 0;
		const body = new ReadableStream({
			pull(controller) {
				if (chunksRead++ < 50) controller.enqueue(chunk);
				else controller.close();
			},
		});
		const res = await request("/api/analyze-packages", {
			method: "POST",
			body,
			duplex: "half",
		} as RequestInit);
		expect(res.status).toBe(413);
		expect(await res.json()).toEqual({ error: "Payload too large (max 5MB)" });
		expect(chunksRead).toBeLessThan(10);
	});

	// Current behavior: a body that is not JSON surfaces as a generic 500.
	it("answers malformed JSON with a generic 500", async () => {
		const res = await postAnalyze("{not json");
		expect(await snapshotOf(res)).toMatchSnapshot();
	});
});

describe("GET /api/package/:registry/:name", () => {
	it("rejects a trailing newline in a NuGet package ID before any registry call", async () => {
		const response = await request("/api/package/nuget/Demo.Package%0A");
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "Invalid package name format for nuget",
		});
		expect(registryUrlsFetched()).toEqual([]);
	});

	it("applies pip exclusions to individual requests", async () => {
		const response = await request(
			"/api/package/pypi/requests?current=!=2.33.0",
		);
		expect(await response.json()).toMatchObject({
			currentVersion: "!=2.33.0",
			status: "outdated",
		});
	});

	it("returns package info", async () => {
		const res = await request("/api/package/npm/hono");
		const snap = await snapshotOf(res);
		expect(snap).toMatchSnapshot({ body: { checkedAt: expect.any(String) } });
	});

	it("compares against ?current=", async () => {
		const res = await request("/api/package/npm/react?current=17.0.2");
		const snap = await snapshotOf(res);
		expect(snap).toMatchSnapshot({ body: { checkedAt: expect.any(String) } });
	});

	it("supports scoped npm packages", async () => {
		const res = await request(
			"/api/package/npm/%40types%2Fnode?current=26.2.0",
		);
		const snap = await snapshotOf(res);
		expect(snap).toMatchSnapshot({ body: { checkedAt: expect.any(String) } });
	});

	it.each([
		["pypi", "/api/package/pypi/requests?current=2.28.0"],
		["pip", "/api/package/pip/flask"],
		["pub", "/api/package/pub/provider?current=6.0.0"],
		["flutter", "/api/package/flutter/http?current=1.5.0"],
		["dart (case-insensitive)", "/api/package/DART/http"],
	])("supports registry alias %s", async (_label, path) => {
		const res = await request(path);
		const snap = await snapshotOf(res);
		expect(snap).toMatchSnapshot({ body: { checkedAt: expect.any(String) } });
	});

	it("rejects an unknown registry", async () => {
		expect(
			await snapshotOf(await request("/api/package/unknown/serde")),
		).toMatchSnapshot();
	});

	it("rejects an invalid package name", async () => {
		expect(
			await snapshotOf(await request("/api/package/pub/Bad-Name")),
		).toMatchSnapshot();
	});

	it("rejects a too long package name", async () => {
		const res = await request(`/api/package/pub/${"a".repeat(65)}`);
		expect(await snapshotOf(res)).toMatchSnapshot();
	});

	it("returns 404 for unknown packages", async () => {
		expect(
			await snapshotOf(await request("/api/package/npm/does-not-exist")),
		).toMatchSnapshot();
	});

	it("returns 502 with no-store for upstream failures", async () => {
		const res = await request("/api/package/npm/broken-pkg");
		expect(await snapshotOf(res)).toMatchSnapshot();
	}, 15_000);
});

describe("cross-cutting behavior", () => {
	it.each(["health", "analyze-packages", "package/npm/hono", "mcp"])(
		"preserves DELETE 405 through Next.js for %s",
		async (path) => {
			const response = await DELETE(
				new Request(`http://localhost/api/${path}`, {
					method: "DELETE",
					headers: { host: "localhost" },
				}),
			);
			expect(response.status).toBe(405);
			if (path === "mcp")
				expect(await response.json()).toMatchObject({ jsonrpc: "2.0" });
			else expect(await response.text()).toBe("");
		},
	);

	it("rate limits per client IP (30 requests per minute)", async () => {
		const ip = "203.0.113.7";
		for (let i = 0; i < 30; i++) {
			expect((await request("/api/health", { ip })).status).toBe(200);
		}
		const res = await request("/api/health", { ip });
		expect(res.status).toBe(429);
		expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
		expect(await res.json()).toEqual({
			error: "Too many requests, please try again later",
		});
		// Other clients are unaffected.
		expect((await request("/api/health")).status).toBe(200);
	});

	it("shares a conservative budget for ambiguous forwarded chains", async () => {
		const headers = { "x-forwarded-for": "198.51.100.1, 10.0.0.1" };
		for (let i = 0; i < 30; i++) await request("/api/health", { headers });
		const res = await request("/api/health", {
			headers: { "x-forwarded-for": "198.51.100.2, 10.9.9.9" },
		});
		expect(res.status).toBe(429);
	});

	it("answers CORS preflight for any origin", async () => {
		const res = await request("/api/analyze-packages", {
			method: "OPTIONS",
			headers: {
				Origin: "chrome-extension://abcdef",
				"Access-Control-Request-Method": "POST",
				"Access-Control-Request-Headers": "content-type",
			},
		});
		expect(res.status).toBe(204);
		expect(res.headers.get("access-control-allow-origin")).toBe("*");
		expect(res.headers.get("access-control-allow-methods")).toContain("POST");
	});

	it("sets the CORS header on regular responses", async () => {
		const res = await request("/api/health", {
			headers: { Origin: "vscode-webview://xyz" },
		});
		expect(res.headers.get("access-control-allow-origin")).toBe("*");
	});

	it("returns 404 for unknown routes", async () => {
		const res = await request("/api/unknown");
		expect(res.status).toBe(404);
	});
});

describe("cache", () => {
	// Regression: a cached PyPI entry stored under another spelling of the
	// name made the analysis report "Invalid package name".
	it("matches PyPI names case-insensitively without breaking the analysis", async () => {
		await request("/api/package/pip/requests");
		const res = await postAnalyze(
			JSON.stringify({
				content: "Requests==2.28.0\n",
				fileName: "requirements.txt",
			}),
		);
		const body = await res.json();
		expect(body.packages[0]).toMatchObject({
			name: "Requests",
			status: "outdated",
			latestVersion: "2.33.0",
		});
		expect(registryFetch).toHaveBeenCalledTimes(1);
	});

	it("keeps npm names case-sensitive", async () => {
		await request("/api/package/npm/hono");
		const res = await request("/api/package/npm/Hono");
		expect(res.status).toBe(404);
		expect(registryFetch).toHaveBeenCalledTimes(2);
	});
});
