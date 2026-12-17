import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "@/lib/app";
import {
	MAX_ADVISORIES_PER_PACKAGE,
	MAX_CONCURRENT_REQUESTS,
	MAX_OSV_ADVISORIES_PER_ANALYSIS,
	OSV_API_URL,
} from "@/lib/constants";
import { checkLockedPackages } from "@/lib/osv";
import type { PackageInfo } from "@/lib/types";
import { postAnalyze, registryFetch, resetState } from "./helpers";

const pkg = "lock-demo";
const manifest = {
	fileName: "package.json",
	content: JSON.stringify({
		dependencies: { [pkg]: "^1.0.0", hono: "^4.0.0" },
	}),
	lockfile: {
		fileName: "package-lock.json",
		content: JSON.stringify({
			lockfileVersion: 1,
			dependencies: { [pkg]: { version: "1.0.0" } },
		}),
	},
	checkVulnerabilities: true,
};
const analyze = async (options: Record<string, unknown> = {}) =>
	(await postAnalyze(JSON.stringify({ ...manifest, ...options }))).json();
type Query = { package: { name: string; ecosystem: string }; version: string };
const osv =
	vi.fn<(path: string, queries?: Query[]) => Response | Promise<Response>>();
beforeEach(() => {
	resetState();
	osv.mockReset();
	vi.stubGlobal(
		"fetch",
		async (input: string | Request | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "https://index.crates.io/lo/ck/lock-crate")
				return new Response(
					["0.1.0", "0.1.1", "0.1.2"]
						.map((vers) =>
							JSON.stringify({
								name: "lock-crate",
								vers,
								yanked: vers !== "0.1.2",
							}),
						)
						.join("\n"),
				);
			if (!url.startsWith(OSV_API_URL)) return registryFetch(input);
			expect(init?.redirect).toBe("error");
			return osv(
				url.slice(OSV_API_URL.length),
				init?.body ? JSON.parse(String(init.body)).queries : undefined,
			);
		},
	);
});
afterEach(() => vi.unstubAllGlobals());

describe("opt-in security checks", () => {
	it("queries a yanked direct Cargo lock only on opt-in and excludes yanked fixes", async () => {
		const cargo = {
			fileName: "Cargo.toml",
			content: `[package]\nname = "demo"\nversion = "0.1.0"\n[dependencies]\nlock-crate = "0.1.0"`,
			lockfile: {
				fileName: "Cargo.lock",
				content: `version = 4
[[package]]
name = "demo"
version = "0.1.0"
dependencies = ["lock-crate"]
[[package]]
name = "lock-crate"
version = "0.1.0"
source = "registry+https://github.com/rust-lang/crates.io-index"`,
			},
		};
		const id = "RUSTSEC-2026-0003";
		osv
			.mockReturnValueOnce(Response.json({ results: [{ vulns: [{ id }] }] }))
			.mockReturnValueOnce(Response.json({ id }))
			.mockReturnValueOnce(Response.json({ results: [{}] }));
		const normal = await analyze({ ...cargo, checkVulnerabilities: undefined });
		expect(normal.packages[0]).toMatchObject({
			lockedVersion: "0.1.0",
			lockedYanked: true,
			latestWithinRange: "0.1.2",
		});
		expect(normal.packages[0]).not.toHaveProperty("security");
		const unlocked = await analyze({ ...cargo, lockfile: undefined });
		expect(unlocked.packages[0].security.status).toBe("unknown");
		expect(osv).not.toHaveBeenCalled();
		const checked = await analyze(cargo);
		expect(checked.packages[0].lockedYanked).toBe(true);
		expect(checked.packages[0].security).toMatchObject({
			status: "affected",
			recommendedFix: "0.1.2",
			requiresManifestChange: false,
		});
		expect(osv.mock.calls).toEqual([
			[
				"/querybatch",
				[
					{
						package: { ecosystem: "crates.io", name: "lock-crate" },
						version: "0.1.0",
					},
				],
			],
			[`/vulns/${id}`, undefined],
			[
				"/querybatch",
				[
					{
						package: { ecosystem: "crates.io", name: "lock-crate" },
						version: "0.1.2",
					},
				],
			],
		]);
	});

	it("does not query OSV by default or without locked versions", async () => {
		const normal = await analyze({ checkVulnerabilities: undefined });
		expect(normal.summary).not.toHaveProperty("vulnerable");
		expect(normal.packages[0]).not.toHaveProperty("security");
		const unknown = await analyze({ lockfile: undefined });
		expect(unknown.packages[0].security.status).toBe("unknown");
		expect(osv).not.toHaveBeenCalled();
		expect(
			(
				await postAnalyze(
					JSON.stringify({ ...manifest, checkVulnerabilities: "false" }),
				)
			).status,
		).toBe(400);
	});

	it("checks only the exact lock, filters ranges, verifies fixes and caches details", async () => {
		const id = "GHSA-test-1111-2222";
		osv.mockImplementation((path, queries) => {
			if (path === "/querybatch")
				return Response.json({
					results: queries?.map((q) =>
						q.version === "1.0.0" ? { vulns: [{ id }, { id }] } : {},
					),
				});
			return Response.json({
				id,
				summary: "Example",
				database_specific: { severity: "HIGH" },
				affected: [
					{
						package: { name: pkg, ecosystem: "npm" },
						ranges: [
							{
								type: "SEMVER",
								events: [
									{ introduced: "0" },
									{ fixed: "1.2.0" },
									{ introduced: "3.0.0" },
									{ fixed: "3.1.0" },
								],
							},
						],
					},
					{
						package: { name: "other", ecosystem: "npm" },
						ranges: [
							{
								type: "SEMVER",
								events: [{ introduced: "0" }, { fixed: "9.9.9" }],
							},
						],
					},
				],
			});
		});
		const result = await analyze();
		expect(result.summary.vulnerable).toBe(1);
		expect(result.packages[0].security).toMatchObject({
			status: "affected",
			recommendedFix: "1.2.0",
			requiresManifestChange: false,
			advisories: [
				{
					id,
					url: `https://osv.dev/vulnerability/${id}`,
					severity: "HIGH",
					fixedVersions: ["1.2.0"],
					affectedRanges: ["* <1.2.0"],
				},
			],
		});
		expect(result.packages[1].security.status).toBe("unknown");
		expect(osv.mock.calls[0][1]).toEqual([
			{ package: { name: pkg, ecosystem: "npm" }, version: "1.0.0" },
		]);
		expect(osv.mock.calls[2][1]?.map((q) => q.version)).toEqual([
			"1.2.0",
			"2.0.0",
		]);
		await analyze();
		expect(
			osv.mock.calls.filter(([path]) => path === `/vulns/${id}`),
		).toHaveLength(1);
	});

	it("can recommend a verified release outside the range and retain an ID after detail failure", async () => {
		osv.mockImplementation((_, queries) =>
			queries
				? Response.json({
						results: queries.map((q) =>
							q.version === "2.0.0" ? {} : { vulns: [{ id: "CVE-2025-1234" }] },
						),
					})
				: new Response(null, { status: 503 }),
		);
		expect((await analyze()).packages[0].security).toMatchObject({
			status: "affected",
			advisories: [{ id: "CVE-2025-1234" }],
			recommendedFix: "2.0.0",
			requiresManifestChange: true,
		});
	});

	it.each([
		{
			devDependencies: { react: "18.2.0" },
			peerDependencies: { react: "^18" },
		},
		{ dependencies: { react: "18.2.0" } },
	])("checks the installed declaration for lock root %j", async (root) => {
		const id = "CVE-2026-1234";
		osv.mockImplementation((_, queries) =>
			queries
				? Response.json({
						results: queries.map(({ version }) =>
							version === "18.2.0" ? { vulns: [{ id }] } : {},
						),
					})
				: Response.json({ id }),
		);
		const result = await analyze({
			content: JSON.stringify({
				devDependencies: { react: "18.2.0" },
				peerDependencies: { react: "^18" },
			}),
			lockfile: {
				fileName: "package-lock.json",
				content: JSON.stringify({
					lockfileVersion: 3,
					packages: { "": root, "node_modules/react": { version: "18.2.0" } },
				}),
			},
		});
		expect(result.packages[0]).toMatchObject({
			name: "react",
			currentVersion: "18.2.0",
			lockedVersion: "18.2.0",
			latestWithinRange: "18.2.0",
			security: {
				status: "affected",
				recommendedFix: "18.3.1",
				requiresManifestChange: true,
			},
		});
	});

	it("keeps a reduced lock with only the manifest's peer range unknown", async () => {
		const result = await analyze({
			content: JSON.stringify({
				devDependencies: { react: "18.2.0" },
				peerDependencies: { react: "^18" },
			}),
			lockfile: {
				fileName: "package-lock.json",
				content: JSON.stringify({
					lockfileVersion: 3,
					packages: {
						"": { dependencies: { react: "^18" } },
						"node_modules/react": { version: "18.2.0" },
					},
				}),
			},
		});
		expect(result.packages[0]).not.toHaveProperty("lockedVersion");
		expect(result.packages[0].security.status).toBe("unknown");
		expect(osv).not.toHaveBeenCalled();
	});

	it("does not recommend an unverified candidate", async () => {
		osv
			.mockReturnValueOnce(
				Response.json({ results: [{ vulns: [{ id: "CVE-2026-0001" }] }] }),
			)
			.mockImplementation(() => new Response(null, { status: 503 }));
		const result = (await analyze()).packages[0].security;
		expect(result.status).toBe("affected");
		expect(result).not.toHaveProperty("recommendedFix");
	});

	it.each([
		{ results: [] },
		{ results: [{ next_page_token: "more" }] },
		{ results: [{ vulns: [{ id: "../bad" }] }] },
		{ results: [{ error: "failed" }] },
		{ results: [{ future_field: true }] },
		{ results: [{ vulns: [] }], error: "failed" },
	])("never treats an incomplete result as clear", async (body) => {
		osv.mockReturnValueOnce(Response.json(body));
		expect((await analyze()).packages[0].security).toMatchObject({
			status: "error",
			incomplete: true,
		});
		expect(osv).toHaveBeenCalledTimes(1);
	});

	it("accepts additional fields in a recognized complete result", async () => {
		osv.mockReturnValueOnce(
			Response.json({
				results: [{ vulns: [], future_field: true }],
				future_metadata: [],
			}),
		);
		expect((await analyze()).packages[0].security).toEqual({
			status: "clear",
			advisories: [],
		});
	});

	it("retains confirmed matches on partial pages", async () => {
		const id = "CVE-2026-9876";
		osv
			.mockReturnValueOnce(
				Response.json({
					results: [
						{
							vulns: [{ id, modified: "2026-12-17", additional: true }],
							next_page_token: "next",
							future_field: true,
						},
					],
				}),
			)
			.mockReturnValueOnce(Response.json({ id, summary: "First page match" }));
		expect((await analyze()).packages[0].security).toEqual({
			status: "affected",
			incomplete: true,
			advisories: [
				{
					id,
					url: `https://osv.dev/vulnerability/${id}`,
					summary: "First page match",
				},
			],
		});
		expect(osv.mock.calls.map(([path]) => path)).toEqual([
			"/querybatch",
			`/vulns/${id}`,
		]);
	});

	it("does not recommend a candidate on a partial page without matches", async () => {
		const id = "CVE-2026-5678";
		osv
			.mockReturnValueOnce(Response.json({ results: [{ vulns: [{ id }] }] }))
			.mockReturnValueOnce(Response.json({ id }))
			.mockImplementation((_, queries) =>
				Response.json({
					results: queries?.map(() => ({ next_page_token: "next" })),
				}),
			);
		const result = (await analyze()).packages[0].security;
		expect(result).toMatchObject({ status: "affected", incomplete: true });
		expect(result).not.toHaveProperty("recommendedFix");
	});

	const packageAt = (index: number): PackageInfo => ({
		packageManager: "npm",
		name: `limit-demo-${index}`,
		currentVersion: "^1",
		lockedVersion: "1.0.0",
		latestVersion: "1.0.0",
		status: "up-to-date",
	});
	const requirementsFor = (items: PackageInfo[]) =>
		Object.fromEntries(
			items.map(({ name, currentVersion }) => [name, currentVersion]),
		);

	it("checks exact Cargo locks, matches crate advisory names and verifies candidates by declaration", async () => {
		const name = "lock_demo";
		const id = "RUSTSEC-2026-0001";
		const items = ["0.1.0", "=0.1.0", "0.2.0"].map(
			(currentVersion): PackageInfo => ({
				...packageAt(0),
				packageManager: "cargo",
				name,
				currentVersion,
				lockedVersion: "0.1.0",
			}),
		);
		osv.mockImplementation((_, queries) =>
			queries
				? Response.json({
						results: queries.map(({ version }) =>
							["0.1.0", "0.1.2"].includes(version) ? { vulns: [{ id }] } : {},
						),
					})
				: Response.json({
						id,
						affected: [
							{
								package: { name, ecosystem: "npm" },
								ranges: [
									{
										type: "SEMVER",
										events: [{ introduced: "0" }, { fixed: "9.0.0" }],
									},
								],
							},
							{
								package: { name: "Lock-Demo", ecosystem: "crates.io" },
								ranges: [
									{
										type: "SEMVER",
										events: [{ introduced: "0" }, { fixed: "0.1.1" }],
									},
								],
							},
						],
					}),
		);
		await checkLockedPackages(
			items,
			{},
			() => ({
				// Crates.io registry metadata excludes yanked releases, such as 0.1.1.
				versions: ["0.1.0", "0.1.2", "0.1.3-alpha.1", "0.1.3", "0.2.0"],
			}),
			undefined,
			(pkg) => pkg.currentVersion,
		);
		const lock = {
			package: { ecosystem: "crates.io", name },
			version: "0.1.0",
		};
		expect(osv.mock.calls[0][1]).toEqual([lock, lock]);
		expect(osv.mock.calls[2][1]).toEqual(
			["0.1.2", "0.1.3", "0.2.0", "0.1.2", "0.1.3", "0.2.0"].map((version) => ({
				...lock,
				version,
			})),
		);
		expect(items.map(({ security }) => security)).toMatchObject([
			{
				status: "affected",
				recommendedFix: "0.1.3",
				requiresManifestChange: false,
				advisories: [{ id, fixedVersions: ["0.1.1"] }],
			},
			{
				status: "affected",
				recommendedFix: "0.1.3",
				requiresManifestChange: true,
			},
			{ status: "unknown" },
		]);
	});

	it("keeps checking Cargo locks when registry data is unavailable", async () => {
		const pkg: PackageInfo = {
			...packageAt(0),
			packageManager: "cargo",
			currentVersion: "1",
		};
		const id = "RUSTSEC-2026-0002";
		osv
			.mockReturnValueOnce(Response.json({ results: [{ vulns: [{ id }] }] }))
			.mockReturnValueOnce(Response.json({ id }));
		await checkLockedPackages([pkg], requirementsFor([pkg]), () => undefined);
		expect(pkg.security).toMatchObject({
			status: "affected",
			advisories: [{ id }],
		});
		expect(pkg.security).not.toHaveProperty("recommendedFix");
		expect(osv).toHaveBeenCalledTimes(2);
	});

	it("flags per-package and per-analysis truncation while preserving confirmed IDs", async () => {
		const items = Array.from(
			{
				length:
					MAX_OSV_ADVISORIES_PER_ANALYSIS / MAX_ADVISORIES_PER_PACKAGE + 1,
			},
			(_, i) => packageAt(i),
		);
		osv.mockImplementation((path, queries) =>
			queries
				? Response.json({
						results: queries.map((_, index) => ({
							vulns: Array.from(
								{ length: MAX_ADVISORIES_PER_PACKAGE + Number(index === 0) },
								(_, advisory) => ({ id: `CVE-2026-${index}-${advisory}` }),
							),
						})),
					})
				: Response.json({
						id: path.slice("/vulns/".length),
						summary: "Details",
					}),
		);
		await checkLockedPackages(items, requirementsFor(items), () => ({}));
		expect(
			osv.mock.calls.filter(([path]) => path.startsWith("/vulns/")),
		).toHaveLength(MAX_OSV_ADVISORIES_PER_ANALYSIS);
		expect(items[0].security).toMatchObject({
			status: "affected",
			incomplete: true,
		});
		expect(items[0].security?.advisories).toHaveLength(
			MAX_ADVISORIES_PER_PACKAGE,
		);
		expect(items[1].security).not.toHaveProperty("incomplete");
		const last = items.at(-1)?.security;
		expect(last).toMatchObject({ status: "affected", incomplete: true });
		expect(last?.advisories).toHaveLength(MAX_ADVISORIES_PER_PACKAGE);
		expect(last?.advisories[0]).not.toHaveProperty("summary");
	});

	it("bounds concurrent and queued OSV work across analyses", async () => {
		const held = Promise.withResolvers<void>();
		osv.mockImplementation(async () => {
			await held.promise;
			return Response.json({ results: [{}] });
		});
		const items = Array.from({ length: 6 * MAX_CONCURRENT_REQUESTS }, (_, i) =>
			packageAt(i),
		);
		const queued = new AbortController();
		const runs = items.map((item, index) =>
			checkLockedPackages(
				[item],
				requirementsFor([item]),
				() => ({}),
				index === MAX_CONCURRENT_REQUESTS ? queued.signal : undefined,
			),
		);
		try {
			await vi.waitFor(() =>
				expect(osv).toHaveBeenCalledTimes(MAX_CONCURRENT_REQUESTS),
			);
			expect(items.at(-1)?.security).toMatchObject({
				status: "error",
				incomplete: true,
			});
			queued.abort();
			await vi.waitFor(() =>
				expect(items[MAX_CONCURRENT_REQUESTS].security).toMatchObject({
					status: "error",
					incomplete: true,
				}),
			);
		} finally {
			held.resolve();
			await Promise.all(runs);
		}
		expect(osv).toHaveBeenCalledTimes(5 * MAX_CONCURRENT_REQUESTS - 1);
		expect(items[0].security?.status).toBe("clear");
	});

	it("does not start a cancelled lookup", async () => {
		const item: PackageInfo = {
			packageManager: "npm",
			name: pkg,
			currentVersion: "^1",
			lockedVersion: "1.0.0",
			latestVersion: "1.2.0",
			status: "up-to-date",
		};
		await checkLockedPackages(
			[item],
			{ [pkg]: "^1" },
			() => ({}),
			AbortSignal.abort(),
		);
		expect(item.security?.status).toBe("error");
		expect(osv).not.toHaveBeenCalled();
	});

	it("retains affected and failed packages via filtered MCP and omits clear results", async () => {
		const url = new URL("http://localhost/api/mcp");
		const client = new Client({ name: "osv-test", version: "1.0" });
		await client.connect(
			new StreamableHTTPClientTransport(url, {
				fetch: async (input, init) => {
					const req = new Request(input, init);
					req.headers.set("host", url.host);
					return app.fetch(req);
				},
			}),
		);
		try {
			const call = async () =>
				client.callTool({
					name: "analyze_dependencies",
					arguments: {
						...manifest,
						onlyOutdated: true,
						content: JSON.stringify({ dependencies: { hono: "^4.0.0" } }),
						lockfile: {
							fileName: "package-lock.json",
							content: JSON.stringify({
								lockfileVersion: 1,
								dependencies: { hono: { version: "4.13.7" } },
							}),
						},
					},
				});
			osv.mockReturnValueOnce(Response.json({ results: [{}] }));
			expect((await call()).structuredContent).toMatchObject({
				summary: { vulnerable: 0 },
				packages: [],
			});
			osv.mockReturnValueOnce(new Response(null, { status: 500 }));
			expect((await call()).structuredContent).toMatchObject({
				packages: [{ security: { status: "error", incomplete: true } }],
			});
			osv
				.mockReturnValueOnce(
					Response.json({ results: [{ vulns: [{ id: "CVE-2024-4444" }] }] }),
				)
				.mockReturnValueOnce(new Response(null, { status: 500 }));
			expect((await call()).structuredContent).toMatchObject({
				summary: { vulnerable: 1 },
				packages: [{ security: { status: "affected", incomplete: true } }],
			});
		} finally {
			await client.close();
		}
	});
});
