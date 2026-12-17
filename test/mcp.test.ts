// End-to-end tests for the MCP endpoint (/api/mcp) using real MCP clients:
// the v2 client on the 2026-07-28 protocol, the v2 client in its default
// legacy (2025) mode, and the v1 SDK client most hosts still ship.

import {
	Client as ClientV2,
	StreamableHTTPClientTransport as TransportV2,
} from "@modelcontextprotocol/client";
import { Client as ClientV1 } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as TransportV1 } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { app } from "@/lib/app";
import { nextIp, registryFetch, request, resetState } from "./helpers";

const MCP_URL = new URL("http://localhost/api/mcp");

// Routes the MCP client's HTTP traffic into the Hono app in-process, with a
// distinct client IP per connection so rate limiting stays out of the way.
function appFetch(ip: string) {
	return async (input: string | URL | Request, init?: RequestInit) => {
		const req = new Request(input, init);
		req.headers.set("host", MCP_URL.host);
		req.headers.set("x-forwarded-for", ip);
		return app.fetch(req);
	};
}

interface McpClient {
	listTools(): Promise<{ tools: Array<Record<string, unknown>> }>;
	callTool(params: {
		name: string;
		arguments?: Record<string, unknown>;
	}): Promise<Record<string, unknown>>;
	close(): Promise<void>;
}

const clientFactories: Array<[string, () => Promise<McpClient>]> = [
	[
		"v2 client, 2026-07-28 protocol",
		async () => {
			const client = new ClientV2(
				{ name: "test", version: "1.0.0" },
				{ versionNegotiation: { mode: "auto" } },
			);
			await client.connect(
				new TransportV2(MCP_URL, { fetch: appFetch(nextIp()) }),
			);
			return client as unknown as McpClient;
		},
	],
	[
		"v2 client, legacy 2025 protocol",
		async () => {
			const client = new ClientV2({ name: "test", version: "1.0.0" });
			await client.connect(
				new TransportV2(MCP_URL, { fetch: appFetch(nextIp()) }),
			);
			return client as unknown as McpClient;
		},
	],
	[
		"v1 SDK client",
		async () => {
			const client = new ClientV1({ name: "test", version: "1.0.0" });
			await client.connect(
				new TransportV1(MCP_URL, { fetch: appFetch(nextIp()) }),
			);
			return client as unknown as McpClient;
		},
	],
];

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

describe.each(clientFactories)("MCP over %s", (_label, connect) => {
	let client: McpClient;

	beforeEach(async () => {
		client = await connect();
	});
	afterEach(async () => {
		await client.close();
	});
	it.each([
		[
			"nuget",
			"_Demo.Package_",
			"Demo.csproj",
			'<Project><ItemGroup><PackageReference Include="_Demo.Package_" Version="1.0.0" /></ItemGroup></Project>',
			"1.0.0",
			"1.2.0.4",
			"up-to-date",
		],
		[
			"github-actions",
			"example/test-action",
			".github/workflows/test.yaml",
			"jobs:\n  test:\n    steps:\n      - uses: example/test-action@v1",
			"v1",
			"v2",
			"outdated",
		],
	])(
		"analyzes and looks up %s",
		async (registry, name, fileName, content, currentVersion, latestVersion, status) => {
			const analysis = await client.callTool({
				name: "analyze_dependencies",
				arguments: { content, fileName },
			});
			expect(analysis.structuredContent).toMatchObject({
				packages: [
					{
						name,
						packageManager: registry,
						currentVersion,
						latestVersion,
						status,
					},
				],
				summary: { total: 1 },
			});
			const lookup = await client.callTool({
				name: "get_package_info",
				arguments: { name, registry, currentVersion },
			});
			expect(lookup.structuredContent).toMatchObject({
				name,
				registry,
				latestVersion,
				status,
			});
		},
	);

	it("treats an empty Actions currentVersion as absent", async () => {
		const result = await client.callTool({
			name: "get_package_info",
			arguments: {
				registry: "github-actions",
				name: "example/test-action",
				currentVersion: "",
			},
		});
		expect(result.isError).toBeFalsy();
		expect(result.structuredContent).toMatchObject({ latestVersion: "v2.0.0" });
		expect(result.structuredContent).not.toHaveProperty("currentVersion");
		expect(result.structuredContent).not.toHaveProperty("status");
	});

	it("detects Composer requirements and filters platform entries", async () => {
		const result = await client.callTool({
			name: "analyze_dependencies",
			arguments: {
				content: JSON.stringify({
					require: { php: "^8", "vendor/logger": "^2" },
				}),
			},
		});
		expect(result.structuredContent).toMatchObject({
			packages: [
				{
					name: "vendor/logger",
					packageManager: "composer",
					status: "up-to-date",
				},
			],
			summary: { total: 1 },
		});
	});

	it("returns the package history when no repository is available", async () => {
		const result = await client.callTool({
			name: "get_package_changelog",
			arguments: {
				name: "http",
				registry: "pub",
				fromVersion: "1.0.0",
				toVersion: "1.5.0",
			},
		});
		expect(result.structuredContent).toEqual({
			entries: [],
			sourceUrl: "https://pub.dev/packages/http/versions",
			incomplete: true,
		});
	});

	it("analyzes Cargo declarations and looks up crates.io packages", async () => {
		const result = await client.callTool({
			name: "analyze_dependencies",
			arguments: {
				content:
					'[package]\nname="demo"\nversion="0.1.0"\n[target.\'cfg(unix)\'.dependencies]\nserialization={package="serde",version="1"}',
				fileName: "Cargo.toml",
				lockfile: {
					fileName: "Cargo.lock",
					content:
						'version=4\n[[package]]\nname="demo"\nversion="0.1.0"\ndependencies=["serde"]\n[[package]]\nname="serde"\nversion="1.0.0"\nsource="registry+https://github.com/rust-lang/crates.io-index"',
				},
				onlyOutdated: true,
			},
		});
		expect(result.structuredContent).toMatchObject({
			packages: [
				{
					name: "serde",
					alias: "serialization",
					target: "cfg(unix)",
					dependencyKind: "normal",
					packageManager: "cargo",
					status: "up-to-date",
					lockedVersion: "1.0.0",
					latestWithinRange: "1.1.0",
				},
			],
			summary: { total: 1, upToDate: 1 },
		});
		const lookup = await client.callTool({
			name: "get_package_info",
			arguments: {
				registry: "crates.io",
				name: "serde",
				currentVersion: "=1.0.0",
			},
		});
		expect(lookup.structuredContent).toMatchObject({
			name: "serde",
			registry: "cargo",
			latestVersion: "1.1.0",
			status: "outdated",
		});
	});

	it("keeps a yanked Cargo lock in onlyOutdated results even without an eligible update", async () => {
		const result = await client.callTool({
			name: "analyze_dependencies",
			arguments: {
				content:
					'[package]\nname="demo"\nversion="0.1.0"\n[dependencies]\nserde="1"',
				fileName: "Cargo.toml",
				lockfile: {
					fileName: "Cargo.lock",
					content:
						'version=4\n[[package]]\nname="demo"\nversion="0.1.0"\ndependencies=["serde"]\n[[package]]\nname="serde"\nversion="1.2.0"\nsource="registry+https://github.com/rust-lang/crates.io-index"',
				},
				onlyOutdated: true,
			},
		});
		expect(result.structuredContent).toEqual({
			packages: [
				{
					name: "serde",
					packageManager: "cargo",
					dependencyKind: "normal",
					currentVersion: "1",
					declaredRange: "1",
					status: "up-to-date",
					lockedVersion: "1.2.0",
					lockedYanked: true,
					latestVersion: "1.1.0",
				},
			],
			summary: { total: 1, upToDate: 1, outdated: 0, errors: 0, deprecated: 0 },
		});
	});

	it("lists the read-only tools with input and output schemas", async () => {
		const { tools } = await client.listTools();
		expect(tools.map((t) => t.name).sort()).toEqual([
			"analyze_dependencies",
			"get_package_changelog",
			"get_package_info",
		]);
		const analyze = tools.find((t) => t.name === "analyze_dependencies");
		expect(analyze?.inputSchema).toMatchObject({
			properties: { onlyOutdated: { type: "boolean" } },
			required: ["content"],
		});
		expect(analyze?.outputSchema).toMatchObject({
			properties: {
				packages: {
					items: { properties: { declaredRange: { type: "string" } } },
				},
			},
		});
		for (const tool of tools) {
			expect(tool.description).toContain("untrusted data");
			expect(tool.inputSchema).toMatchObject({ type: "object" });
			expect(tool.outputSchema).toMatchObject({ type: "object" });
			expect(tool.annotations).toMatchObject({
				readOnlyHint: true,
				destructiveHint: false,
				openWorldHint: true,
			});
		}
	});

	it("analyzes go.mod and Compose with the public registry aliases", async () => {
		const go = await client.callTool({
			name: "analyze_dependencies",
			arguments: {
				content: "module demo\nrequire golang.org/x/text v0.1.0 // indirect",
				fileName: "go.mod",
			},
		});
		expect(go.structuredContent).toMatchObject({
			packages: [
				{
					name: "golang.org/x/text",
					packageManager: "go",
					indirect: true,
					status: "outdated",
					latestVersion: "v0.3.0",
				},
			],
		});
		const compose = await client.callTool({
			name: "analyze_dependencies",
			arguments: {
				content:
					"services:\n  app:\n    image: alpine:3.20\n  local:\n    build: .\n    image: local-app:1.0",
				fileName: "compose.yaml",
			},
		});
		expect(compose.structuredContent).toMatchObject({
			packages: [
				{
					name: "library/alpine",
					alias: "app",
					packageManager: "docker",
					status: "outdated",
					latestVersion: "3.21",
				},
			],
			summary: { total: 1 },
		});
		for (const [registry, name, currentVersion, latestVersion] of [
			["golang", "golang.org/x/text", "v0.1.0", "v0.3.0"],
			["dockerhub", "alpine", "3.20", "3.21"],
		]) {
			const lookup = await client.callTool({
				name: "get_package_info",
				arguments: { registry, name, currentVersion },
			});
			expect(lookup.structuredContent).toMatchObject({
				latestVersion,
				status: "outdated",
			});
		}
	});

	it("counts direct dependencies without leaking URLs in filtered results", async () => {
		const result = await client.callTool({
			name: "analyze_dependencies",
			arguments: {
				content: "demo[dev] @ https://example.org/archive.whl\nflask>=3",
				fileName: "requirements.txt",
				onlyOutdated: true,
			},
		});
		expect(result.structuredContent).toMatchObject({
			packages: [{ name: "demo", status: "error", currentVersion: "url" }],
			summary: { total: 2, errors: 1, upToDate: 1 },
		});
		expect(JSON.stringify(result)).not.toContain("example.org");
		expect(registryFetch).toHaveBeenCalledTimes(1);
	});

	it("returns the full pip specifier as declaredRange, like REST", async () => {
		const content =
			"requests<3,>=2\nflask>=2,<3\nfoo===https://example.org/x\n";
		const result = await client.callTool({
			name: "analyze_dependencies",
			arguments: { content, fileName: "requirements.txt", onlyOutdated: true },
		});
		expect(result.structuredContent).toMatchObject({
			packages: [
				{
					name: "flask",
					currentVersion: "2",
					declaredRange: ">=2,<3",
					status: "outdated",
				},
				{ name: "foo", currentVersion: "unknown", status: "error" },
			],
			summary: { total: 3, upToDate: 1, outdated: 1, errors: 1 },
		});
		const { packages } = result.structuredContent as {
			packages: Array<Record<string, unknown>>;
		};
		expect(packages[0]).not.toHaveProperty("versionDiff");
		expect(packages[1]).not.toHaveProperty("declaredRange");
		expect(JSON.stringify(result)).not.toContain("example.org");

		const rest = await request("/api/analyze-packages", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ content, fileName: "requirements.txt" }),
		});
		const restPackages = (await rest.json()).packages as Array<{
			name: string;
		}>;
		expect(restPackages.filter((pkg) => pkg.name !== "requests")).toEqual(
			packages,
		);
	});

	it("analyze_dependencies returns the same data as the REST endpoint", async () => {
		const content = JSON.stringify({
			dependencies: { hono: "^4.0.0", react: "~18.2.0" },
			devDependencies: { "@types/node": "24.0.0" },
		});
		const result = await client.callTool({
			name: "analyze_dependencies",
			arguments: { content, fileName: "package.json" },
		});
		expect(result.isError).toBeFalsy();

		const rest = await request("/api/analyze-packages", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ content, fileName: "package.json" }),
		});
		const restBody = await rest.json();

		expect(result.structuredContent).toEqual(restBody);
		const [text] = result.content as Array<{ type: string; text: string }>;
		expect(JSON.parse(text.text)).toEqual(restBody);
		expect(restBody.summary).toEqual({
			total: 3,
			upToDate: 1,
			outdated: 2,
			errors: 0,
			deprecated: 0,
		});
	});

	it("analyze_dependencies with onlyOutdated keeps only packages needing attention", async () => {
		const content = JSON.stringify({
			dependencies: {
				hono: "^4.0.0", // up to date
				react: "~18.2.0", // outdated
				"does-not-exist": "1.0.0", // error
			},
		});
		const result = await client.callTool({
			name: "analyze_dependencies",
			arguments: { content, fileName: "package.json", onlyOutdated: true },
		});
		expect(result.isError).toBeFalsy();
		const output = result.structuredContent as {
			packages: Array<{ name: string; status: string }>;
			summary: Record<string, number>;
		};
		expect(output.packages.map((p) => [p.name, p.status])).toEqual([
			["react", "outdated"],
			["does-not-exist", "error"],
		]);
		// The summary still describes the whole manifest.
		expect(output.summary).toEqual({
			total: 3,
			upToDate: 1,
			outdated: 1,
			errors: 1,
			deprecated: 0,
		});
		const [text] = result.content as Array<{ text: string }>;
		expect(JSON.parse(text.text)).toEqual(output);
	});

	it("analyze_dependencies with onlyOutdated keeps up-to-date deprecated packages", async () => {
		const result = await client.callTool({
			name: "analyze_dependencies",
			arguments: {
				content: JSON.stringify({
					dependencies: { hono: "^4.0.0", request: "2.88.2" },
				}),
				fileName: "package.json",
				onlyOutdated: true,
			},
		});
		expect(result.structuredContent).toMatchObject({
			packages: [
				{
					name: "request",
					status: "up-to-date",
					metadata: {
						deprecated: "request has been deprecated",
						deprecationScope: "latest",
					},
				},
			],
			summary: { total: 2, upToDate: 2, deprecated: 1 },
		});
		expect(
			(result.structuredContent as { packages: unknown[] }).packages,
		).toHaveLength(1);
	});

	it("analyze_dependencies with onlyOutdated keeps locked in-range updates and locked notices", async () => {
		const content = JSON.stringify({
			dependencies: { hono: "^4.0.0", "@scope/locked": "^1.0.0" },
		});
		const analyze = async (scopedVersion: string) => {
			const result = await client.callTool({
				name: "analyze_dependencies",
				arguments: {
					content,
					fileName: "package.json",
					onlyOutdated: true,
					lockfile: {
						fileName: "package-lock.json",
						content: JSON.stringify({
							lockfileVersion: 2,
							packages: {
								"": {
									dependencies: { hono: "^4.0.0", "@scope/locked": "^1.0.0" },
								},
								"node_modules/hono": { version: "4.13.7" },
								"node_modules/@scope/locked": { version: scopedVersion },
							},
						}),
					},
				},
			});
			expect(result.isError).toBeFalsy();
			return result.structuredContent as {
				packages: Array<Record<string, unknown>>;
				summary: Record<string, number>;
			};
		};

		// hono is locked at the highest release its range allows: omitted.
		const update = await analyze("1.0.0");
		expect(update.packages).toEqual([
			expect.objectContaining({
				name: "@scope/locked",
				status: "up-to-date",
				lockedVersion: "1.0.0",
				latestWithinRange: "1.0.1",
			}),
		]);
		expect(update.packages[0]).not.toHaveProperty("lockedDeprecated");
		expect(update.summary).toMatchObject({
			total: 2,
			upToDate: 2,
			deprecated: 0,
		});

		const notice = await analyze("1.0.2");
		expect(notice.packages).toEqual([
			expect.objectContaining({
				name: "@scope/locked",
				lockedVersion: "1.0.2",
				lockedDeprecated: "broken build",
			}),
		]);
		expect(notice.packages[0]).not.toHaveProperty("latestWithinRange");
		expect(notice.summary).toMatchObject({ total: 2, deprecated: 1 });
	});

	it("keeps a Yarn Berry in-range update in filtered MCP results", async () => {
		const result = await client.callTool({
			name: "analyze_dependencies",
			arguments: {
				content: JSON.stringify({ dependencies: { hono: "^4.0.0" } }),
				onlyOutdated: true,
				lockfile: {
					fileName: "yarn.lock",
					content:
						'__metadata:\n  version: 8\n"hono@npm:^4.0.0":\n  version: 4.0.1\n  resolution: "hono@npm:4.0.1"\n',
				},
			},
		});
		expect(result.structuredContent).toMatchObject({
			packages: [{ lockedVersion: "4.0.1", latestWithinRange: "4.13.7" }],
		});
	});

	it("analyze_dependencies rejects a lockfile with another file name", async () => {
		const result = await client.callTool({
			name: "analyze_dependencies",
			arguments: {
				content: JSON.stringify({ dependencies: { hono: "^4.0.0" } }),
				lockfile: { fileName: "unknown.lock", content: "{}" },
			},
		});
		expect(result.isError).toBe(true);
	});

	it("analyze_dependencies returns every package when onlyOutdated is false", async () => {
		const result = await client.callTool({
			name: "analyze_dependencies",
			arguments: {
				content: JSON.stringify({ dependencies: { hono: "^4.0.0" } }),
				onlyOutdated: false,
			},
		});
		const output = result.structuredContent as { packages: unknown[] };
		expect(output.packages).toHaveLength(1);
	});

	it("analyze_dependencies reports parse errors as tool errors", async () => {
		const result = await client.callTool({
			name: "analyze_dependencies",
			arguments: { content: "not a manifest {", fileName: "package.json" },
		});
		expect(result.isError).toBe(true);
		const [text] = result.content as Array<{ text: string }>;
		expect(text.text).toMatch(/^Failed to parse file content: /);
	});

	it("analyze_dependencies rejects a disallowed file extension", async () => {
		const result = await client.callTool({
			name: "analyze_dependencies",
			arguments: { content: "{}", fileName: "deps.exe" },
		});
		expect(result.isError).toBe(true);
	});

	it("get_package_info compares against currentVersion", async () => {
		const result = await client.callTool({
			name: "get_package_info",
			arguments: { registry: "npm", name: "react", currentVersion: "17.0.2" },
		});
		expect(result.isError).toBeFalsy();
		expect(result.structuredContent).toMatchObject({
			name: "react",
			registry: "npm",
			latestVersion: "19.3.0",
			currentVersion: "17.0.2",
			status: "outdated",
			registryUrl: "https://www.npmjs.com/package/react",
			versionDiff: { majorsBehind: 2, urgency: "high" },
		});
	});

	it("get_package_info accepts registry aliases", async () => {
		const result = await client.callTool({
			name: "get_package_info",
			arguments: { registry: "pypi", name: "requests" },
		});
		expect(result.structuredContent).toMatchObject({
			name: "requests",
			registry: "pip",
			latestVersion: "2.33.0",
		});
	});

	it("get_package_info reports unknown packages as tool errors", async () => {
		const result = await client.callTool({
			name: "get_package_info",
			arguments: { registry: "npm", name: "does-not-exist" },
		});
		expect(result.isError).toBe(true);
		const [text] = result.content as Array<{ text: string }>;
		expect(text.text).toBe("Package not found: does-not-exist on npm");
	});

	it("get_package_info rejects invalid names", async () => {
		const result = await client.callTool({
			name: "get_package_info",
			arguments: { registry: "pub", name: "Bad-Name" },
		});
		expect(result.isError).toBe(true);
		const [text] = result.content as Array<{ text: string }>;
		expect(text.text).toBe("Invalid package name format for pub");
	});
});

describe("MCP HTTP endpoint", () => {
	it("checks the origin on POST even without a preflight", async () => {
		const response = await request("/api/mcp", {
			method: "POST",
			headers: {
				origin: "https://other.example",
				"content-type": "application/json",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(response.status).toBe(403);
	});

	it.each([
		{ host: "other.example" },
		{ origin: "https://other.example" },
		{ origin: "http://localhost:9090" },
		{ origin: "null" },
	] as Record<string, string>[])(
		"rejects disallowed MCP headers %j before preflight",
		async (headers) => {
			const response = await request("/api/mcp", {
				method: "OPTIONS",
				headers,
			});
			expect(response.status).toBe(403);
			expect(response.headers.has("access-control-allow-origin")).toBe(false);
		},
	);

	it("allows configured browser origins", async () => {
		const origin = "http://localhost:3000";
		const response = await request("/api/mcp", {
			method: "OPTIONS",
			headers: { origin },
		});
		expect(response.headers.get("access-control-allow-origin")).toBe(origin);
	});

	it("answers GET (2025 SSE stream) with 405 since it is stateless", async () => {
		const res = await request("/api/mcp", {
			headers: { Accept: "text/event-stream" },
		});
		expect(res.status).toBe(405);
	});

	it("uses its own rate limit budget, separate from the REST API", async () => {
		const ip = "203.0.113.50";
		for (let i = 0; i < 30; i++) {
			expect((await request("/api/health", { ip })).status).toBe(200);
		}
		expect((await request("/api/health", { ip })).status).toBe(429);

		// The REST budget is exhausted, but /mcp still answers.
		const res = await request("/api/mcp", {
			ip,
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: {
					protocolVersion: "2025-06-18",
					capabilities: {},
					clientInfo: { name: "curl", version: "1" },
				},
			}),
		});
		expect(res.status).toBe(200);
		// 2025-era stateless responses are a single-event SSE stream.
		const text = await res.text();
		const data = text
			.split("\n")
			.find((line) => line.startsWith("data: "))
			?.slice("data: ".length);
		expect(JSON.parse(data ?? "null").result.serverInfo).toMatchObject({
			name: "depman",
		});
	});
});
