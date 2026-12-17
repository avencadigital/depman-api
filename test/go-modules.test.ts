import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CacheService } from "@/lib/cache-service";
import { fromGo } from "@/lib/go-modules";
import { parseManifest } from "@/lib/parsers";
import { postAnalyze, request } from "./helpers";

const manifest = `
module example.com/sample
go 1.24
require (
	github.com/Example/Module/v2 v2.0.0
	golang.org/x/text v0.1.0 // indirect
	github.com/Example/Replace v1.0.0
	github.com/Example/Pseudo v0.0.0-20250202123456-abcdef123456
	github.com/Example/Incompatible v2.0.0+incompatible
	github.com/Example/Excluded v1.0.0
	internal.example/secret v1.0.0
)
require "github.com/Secrets/Project" "v1.0.0"
replace (
	github.com/Example/Replace => ../../local-private
	github.com/Example/Module/v2 v2.2.0 => ../../local-preview
)
exclude github.com/Example/Excluded v1.0.0
exclude (
	github.com/Example/Module/v2 v2.3.0
)
`;
const goURL = "https://proxy.golang.org/github.com/!example/!module/v2/@v/list";
const textURL = "https://proxy.golang.org/golang.org/x/text/@v/list";
const list =
	"v3.0.0\nv2.3.0\r\nv2.1.0\nv2.0.0\nv2.8.0-rc.1\nv2.2.0\nv2.3.1-0.20250202123456-abcdef123456\n";
const fetchRegistry = vi.fn(async (url: string, _options?: RequestInit) => {
	if (url === goURL) return new Response(list);
	if (url === textURL)
		return new Response("v0.1.0\nv0.2.0\nv2.0.0+incompatible\n");
	return new Response(null, { status: 410 });
});
beforeEach(() => {
	CacheService.getInstance().clear();
	fetchRegistry.mockClear();
	vi.stubEnv("GOPRIVATE", "github.com/Secret*");
	vi.stubEnv("GONOPROXY", "gitlab.com/teams/*");
	vi.stubGlobal("fetch", fetchRegistry);
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe("Go Modules analysis", () => {
	it("detects go.mod and parses block, quoted and indirect declarations", () => {
		const parsed = parseManifest(manifest);
		expect(parsed.packageManager).toBe("go");
		expect(parsed.dependencies).toMatchObject([
			{ name: "github.com/Example/Module/v2", requirement: "v2.0.0" },
			{ name: "golang.org/x/text", requirement: "v0.1.0", indirect: true },
			{
				name: "github.com/Example/Replace",
				error: "Replaced Go modules are not supported",
			},
			{
				name: "github.com/Example/Pseudo",
				error: "Unsupported Go module version",
			},
			{
				name: "github.com/Example/Incompatible",
				error: "Unsupported Go module version",
			},
			{
				name: "github.com/Example/Excluded",
				error: "This Go module version is excluded",
			},
			{
				name: "internal.example/secret",
				error: "Private or unsupported Go module host",
			},
			{
				name: "github.com/Secrets/Project",
				error: "Private or unsupported Go module host",
			},
		]);
		expect(fromGo("module local\n", "go.mod")?.dependencies).toEqual([]);
		expect(() => fromGo("module local\nrequire (\n", "go.mod")).toThrow(
			"Invalid go.mod",
		);
		expect(() =>
			fromGo("module local\nrequire github.com/foo/bar", "go.mod"),
		).toThrow("Invalid go.mod require directive");
		expect(parseManifest("module==1.4\n").packageManager).toBe("pip");
		expect(() =>
			fromGo('module local\nrequire "github.com/test/mod v1.0.0'),
		).toThrow("Invalid go.mod string");
	});

	it("looks up only eligible module paths and excludes incompatible releases", async () => {
		const response = await postAnalyze(
			JSON.stringify({ fileName: "go.mod", content: manifest }),
		);
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.summary).toEqual({
			total: 8,
			upToDate: 0,
			outdated: 2,
			errors: 6,
			deprecated: 0,
		});
		expect(body.packages[0]).toMatchObject({
			name: "github.com/Example/Module/v2",
			packageManager: "go",
			status: "outdated",
			currentVersion: "v2.0.0",
			declaredRange: "v2.0.0",
			latestVersion: "v2.1.0",
		});
		expect(body.packages[1]).toMatchObject({
			indirect: true,
			latestVersion: "v0.2.0",
		});
		expect(JSON.stringify(body)).not.toMatch(/local-private|local-preview/);
		expect(fetchRegistry.mock.calls.map(([url]) => url).sort()).toEqual(
			[goURL, textURL].sort(),
		);
		expect(fetchRegistry).toHaveBeenCalledWith(
			goURL,
			expect.objectContaining({
				redirect: "error",
				headers: { Accept: "text/plain" },
			}),
		);
	});

	it("uses the Go alias for safe single lookups and never queries private or mismatched paths", async () => {
		const encodedName = encodeURIComponent("github.com/Example/Module/v2");
		const response = await request(
			`/api/package/golang/${encodedName}?current=v2.0.0`,
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			registry: "go",
			status: "outdated",
			latestVersion: "v2.3.0",
			registryUrl: "https://pkg.go.dev/github.com/Example/Module/v2",
		});
		for (const path of [
			`/api/package/go/${encodedName}?current=v1.0.0`,
			`/api/package/go/${encodedName}?current=v2.0.0-20250202123456-abcdef123456`,
			"/api/package/go/github.com%2FSecrets%2FProject",
			"/api/package/go/gitlab.com%2Fteams%2Finternal%2Fapp",
			"/api/package/go/github.com%2Fexample%2F..%2F@evil.invalid",
		]) {
			expect((await request(path)).status).toBe(400);
		}
		expect(fetchRegistry).toHaveBeenCalledTimes(1);
		const missing = await request(
			"/api/package/go/github.com%2Fexample%2Fmissing",
		);
		expect(missing.status).toBe(404);
	});
});
