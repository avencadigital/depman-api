import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { app } from "@/lib/app";
import { getChangelog } from "@/lib/changelog";
import {
	fetchGitHubActionTags,
	GitHubActionRegistryError,
} from "@/lib/github-actions-registry";
import { request } from "./helpers";

const input = {
	registry: "npm",
	name: "demo",
	fromVersion: "1.0.0",
	toVersion: "1.2.0",
};
const registry = {
	repository: { url: "git+https://github.com/org/demo.git" },
	versions: { "1.0.0": {}, "1.1.0": {}, "1.2.0": {} },
};
const releases = ["1.0.0", "1.2.0", "1.1.9", "2.0.0"].map((v) => ({
	tag_name: `v${v}`,
	body: `Release ${v}`,
	html_url: "https://invalid.test",
}));
function post(data: unknown) {
	return request("/api/package-changelog", {
		method: "POST",
		body: JSON.stringify(data),
	});
}
let now = Date.now();
beforeEach(() => {
	now += 2 * 60 * 60_000;
	vi.spyOn(Date, "now").mockImplementation(() => now);
	vi.stubEnv("CLIENT_IP_HEADER", "x-forwarded-for");
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

function oversized(prefix = "") {
	const cancel = vi.fn();
	const chunks = [
		new TextEncoder().encode(prefix),
		new Uint8Array(8 * 1024 * 1024 + 1),
	];
	const pull = vi.fn(
		(controller: ReadableStreamDefaultController<Uint8Array>) => {
			const chunk = chunks.shift();
			if (chunk) controller.enqueue(chunk);
			else controller.close();
		},
	);
	return {
		response: new Response(
			new ReadableStream({ pull, cancel }, { highWaterMark: 0 }),
		),
		cancel,
		pull,
	};
}

it("limits releases to the interval, fills gaps and caches the result", async () => {
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(Response.json(registry))
		.mockResolvedValueOnce(Response.json(releases))
		.mockResolvedValueOnce(
			new Response(
				"## [1.2.0]\nOld\n## 1.1.0\nFix\n## [Unreleased]\nFuture\n## 1.0.0\nInitial",
			),
		);
	vi.stubGlobal("fetch", fetch);
	const result = await (await post(input)).json();
	expect(result).toMatchObject({
		incomplete: false,
		entries: [
			{
				version: "1.2.0",
				body: "Release 1.2.0",
				url: "https://github.com/org/demo/releases/tag/v1.2.0",
			},
			{ version: "1.1.0", body: "Fix" },
		],
	});
	expect(await (await post(input)).json()).toEqual(result);
	expect(fetch.mock.calls.map(([url]) => url)).toEqual([
		"https://registry.npmjs.org/demo",
		"https://api.github.com/repos/org/demo/releases?per_page=100",
		"https://api.github.com/repos/org/demo/contents/CHANGELOG.md",
	]);
	expect(fetch.mock.calls.every(([, init]) => init.redirect === "error")).toBe(
		true,
	);
});

it("retains partial notes when markdown fails", async () => {
	vi.stubGlobal(
		"fetch",
		vi
			.fn()
			.mockResolvedValueOnce(Response.json(registry))
			.mockResolvedValueOnce(Response.json(releases))
			.mockRejectedValueOnce(new Error()),
	);
	expect(
		await (await post({ ...input, name: "partial" })).json(),
	).toMatchObject({ entries: [{ version: "1.2.0" }], incomplete: true });
});

it("uses crates.io release history with GitHub notes and markdown fallback", async () => {
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(
			Response.json({
				crate: {
					repository: "https://github.com/org/crate-demo.git",
					num_versions: 3,
				},
				versions: [
					{ num: "1.0.0", yanked: true },
					{ num: "1.1.0", yanked: false },
					{ num: "1.2.0", yanked: false },
				],
			}),
		)
		.mockResolvedValueOnce(Response.json(releases))
		.mockResolvedValueOnce(new Response("## 1.1.0\nCrate fix"));
	vi.stubGlobal("fetch", fetch);
	expect(
		await (
			await post({ ...input, registry: "cargo", name: "crate-demo" })
		).json(),
	).toEqual({
		incomplete: false,
		sourceUrl: "https://crates.io/crates/crate-demo/versions",
		entries: [
			{
				version: "1.2.0",
				title: "v1.2.0",
				body: "Release 1.2.0",
				url: "https://github.com/org/crate-demo/releases/tag/v1.2.0",
			},
			{
				version: "1.1.0",
				title: "1.1.0",
				body: "Crate fix",
				url: "https://github.com/org/crate-demo/blob/HEAD/CHANGELOG.md",
			},
		],
	});
	expect(fetch.mock.calls.map(([url]) => url)).toEqual([
		"https://crates.io/api/v1/crates/crate-demo",
		"https://api.github.com/repos/org/crate-demo/releases?per_page=100",
		"https://api.github.com/repos/org/crate-demo/contents/CHANGELOG.md",
	]);
	expect(fetch.mock.calls[0][1]).toMatchObject({
		redirect: "error",
		headers: { "User-Agent": expect.stringContaining("Dep-Man") },
	});
});

it.each([true, false])(
	"uses only matching crate tags in shared repositories (complete: %s)",
	async (complete) => {
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(
				Response.json({
					crate: {
						repository: "https://github.com/org/monorepo",
						num_versions: 3,
					},
					versions: [{ num: "1.0.0" }, { num: "1.1.0" }, { num: "1.2.0" }],
				}),
			)
			.mockResolvedValueOnce(
				Response.json([
					{ tag_name: "other-crate-v1.2.0", body: "Other crate" },
					{ tag_name: "v1.2.0", body: "Unscoped release" },
					{ tag_name: "other_crate-1.1.0", body: "Other crate" },
					{ tag_name: "crate-demo-v1.2.0", body: "Target release" },
					{
						tag_name: "crate-demo-1.1.0",
						body: "Previous release",
						draft: !complete,
					},
					{
						tag_name: "crate-demo-1.1.9",
						body: "Version absent from crates.io",
					},
				]),
			);
		vi.stubGlobal("fetch", fetch);
		const target = { ...input, registry: "cargo", name: "crate-demo" };
		const result = await getChangelog(target, new AbortController().signal);
		expect(result).toEqual({
			incomplete: !complete,
			sourceUrl: "https://crates.io/crates/crate-demo/versions",
			entries: [
				{
					version: "1.2.0",
					title: "crate-demo-v1.2.0",
					body: "Target release",
					url: "https://github.com/org/monorepo/releases/tag/crate-demo-v1.2.0",
				},
				...(complete
					? [
							{
								version: "1.1.0",
								title: "crate-demo-1.1.0",
								body: "Previous release",
								url: "https://github.com/org/monorepo/releases/tag/crate-demo-1.1.0",
							},
						]
					: []),
			],
		});
		expect(fetch).toHaveBeenCalledTimes(2);
	},
);

it.each([
	null,
	"https://github.com@internal.example/org/repo",
	"https://github.com/org/repo/../other",
])(
	"keeps the Cargo registry fallback for unusable repositories",
	async (repository) => {
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(
				Response.json({ crate: { repository }, versions: [{ num: "1.2.0" }] }),
			);
		vi.stubGlobal("fetch", fetch);
		const target = { ...input, registry: "cargo", name: "crate-fallback" };
		expect(await getChangelog(target, new AbortController().signal)).toEqual({
			entries: [],
			incomplete: true,
			sourceUrl: "https://crates.io/crates/crate-fallback/versions",
		});
		expect(fetch).toHaveBeenCalledOnce();
	},
);

it("reports partial Cargo history even when GitHub covers all listed versions", async () => {
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(
			Response.json({
				crate: {
					repository: "https://github.com/org/crate-demo",
					num_versions: 3,
				},
				versions: [{ num: "1.2.0" }],
			}),
		)
		.mockResolvedValueOnce(Response.json(releases));
	vi.stubGlobal("fetch", fetch);
	const target = { ...input, registry: "cargo", name: "crate-partial" };
	expect(
		await getChangelog(target, new AbortController().signal),
	).toMatchObject({
		incomplete: true,
		entries: [{ version: "1.2.0" }],
	});
	expect(fetch).toHaveBeenCalledTimes(2);
});

it("uses the abbreviated npm history and exact release metadata after an oversized response", async () => {
	const full = oversized("{");
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(full.response)
		.mockResolvedValueOnce(Response.json({ versions: registry.versions }))
		.mockResolvedValueOnce(
			Response.json({ version: "1.2.0", repository: registry.repository }),
		)
		.mockResolvedValueOnce(Response.json(releases))
		.mockResolvedValueOnce(new Response("## 1.1.0\nFix"));
	vi.stubGlobal("fetch", fetch);
	expect(
		await (await post({ ...input, name: "@org/large" })).json(),
	).toMatchObject({
		incomplete: false,
		entries: [{ version: "1.2.0" }, { version: "1.1.0" }],
	});
	expect(full.cancel).toHaveBeenCalledOnce();
	expect(full.pull).toHaveBeenCalledTimes(2);
	expect(fetch.mock.calls[1]).toMatchObject([
		"https://registry.npmjs.org/%40org/large",
		{ headers: { Accept: "application/vnd.npm.install-v1+json" } },
	]);
	expect(fetch.mock.calls[2][0]).toBe(
		"https://registry.npmjs.org/%40org/large/1.2.0",
	);
});

it("uses only the verified npm release if both packuments exceed the limit", async () => {
	const full = oversized();
	const abbreviated = oversized();
	vi.stubGlobal(
		"fetch",
		vi
			.fn()
			.mockResolvedValueOnce(full.response)
			.mockResolvedValueOnce(abbreviated.response)
			.mockResolvedValueOnce(
				Response.json({ version: "1.2.0", repository: registry.repository }),
			)
			.mockResolvedValueOnce(
				Response.json([...releases, { tag_name: "1.1.0", body: "Unverified" }]),
			),
	);
	expect(
		await (await post({ ...input, name: "very-large" })).json(),
	).toMatchObject({
		incomplete: true,
		entries: [{ version: "1.2.0" }],
	});
	expect(full.cancel).toHaveBeenCalledOnce();
	expect(abbreviated.cancel).toHaveBeenCalledOnce();
});

it("keeps complete notes from the prefix of an oversized Markdown file", async () => {
	const markdown = oversized("## 1.2.0\nNew notes\n## 1.1.0\nCut off here\n");
	vi.stubGlobal(
		"fetch",
		vi
			.fn()
			.mockResolvedValueOnce(Response.json(registry))
			.mockResolvedValueOnce(Response.json([]))
			.mockResolvedValueOnce(markdown.response),
	);
	expect(
		await (await post({ ...input, name: "large-markdown" })).json(),
	).toMatchObject({
		incomplete: true,
		entries: [{ version: "1.2.0", body: "New notes" }],
	});
	expect(markdown.cancel).toHaveBeenCalledOnce();
	expect(markdown.pull).toHaveBeenCalledTimes(2);
});

it("expires cached failures without applying them to another package or interval", async () => {
	const fetch = vi.fn(async (url: string) => {
		if (url.endsWith("/cached-failure"))
			return new Response(null, { status: 503 });
		if (url.includes("api.github.com")) return Response.json(releases);
		return Response.json(registry);
	});
	vi.stubGlobal("fetch", fetch);
	const bad = { ...input, name: "cached-failure" };
	const first = await (await post(bad)).json();
	expect(first).toMatchObject({ entries: [], incomplete: true });
	expect(await (await post(bad)).json()).toEqual(first);
	expect(fetch).toHaveBeenCalledTimes(1);
	await post({ ...bad, toVersion: "1.1.0" });
	expect(
		await (
			await post({ ...bad, name: "another-package", fromVersion: "1.1.0" })
		).json(),
	).toMatchObject({ entries: [{ version: "1.2.0" }], incomplete: false });
	expect(fetch).toHaveBeenCalledTimes(4);
	now += 30_001;
	await post(bad);
	expect(fetch).toHaveBeenCalledTimes(5);
});

it("shares the rolling GitHub budget across Actions and REST and MCP changelogs", async () => {
	const fetch = vi.fn(async (url: string) => {
		if (url.includes("/tags?")) return Response.json([{ name: "v1" }]);
		return Response.json(url.includes("api.github.com") ? releases : registry);
	});
	vi.stubGlobal("fetch", fetch);
	for (let index = 0; index < 50; index++) {
		await expect(fetchGitHubActionTags(`org/action-${index}`)).resolves.toEqual(
			["v1"],
		);
	}
	await expect(
		fetchGitHubActionTags("org/action-blocked"),
	).rejects.toBeInstanceOf(GitHubActionRegistryError);
	expect(fetch).toHaveBeenCalledTimes(50);
	const target = { ...input, fromVersion: "1.1.0" };
	const changelogs = await Promise.all(
		Array.from({ length: 10 }, (_, index) =>
			post({ ...target, name: `budget-test-${index}` }),
		),
	);
	for (const changelog of changelogs) {
		expect(await changelog.json()).toMatchObject({ incomplete: false });
	}
	const client = new Client({ name: "changelog-test", version: "1.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
			fetch: async (url, init) => {
				const req = new Request(url, init);
				req.headers.set("host", "localhost");
				return app.fetch(req);
			},
		}),
	);
	const run = () =>
		client.callTool({
			name: "get_package_changelog",
			arguments: { ...target, name: "mcp-budget-test" },
		});
	try {
		const blocked = await run();
		expect(blocked.isError).toBeFalsy();
		expect(blocked.structuredContent).toEqual({
			entries: [],
			incomplete: true,
			sourceUrl:
				"https://www.npmjs.com/package/mcp-budget-test?activeTab=versions",
		});
		await run();
		expect(
			fetch.mock.calls.filter(([url]) => url.includes("api.github.com")),
		).toHaveLength(60);
		expect(
			fetch.mock.calls.filter(([url]) => url.endsWith("/mcp-budget-test")),
		).toHaveLength(1);
		now += 60 * 60_000 + 1;
		expect((await run()).structuredContent).toMatchObject({
			incomplete: false,
			entries: [{ version: "1.2.0" }],
		});
	} finally {
		await client.close();
	}
});

it("honors a GitHub rate-limit cooldown without affecting registry access", async () => {
	let limit = true;
	const fetch = vi.fn(async (url: string) => {
		if (!url.includes("api.github.com")) return Response.json(registry);
		if (!limit) return Response.json(releases);
		return new Response(null, {
			status: 403,
			headers: {
				"x-ratelimit-remaining": "0",
				"x-ratelimit-reset": String(Math.ceil((now + 120_000) / 1000)),
			},
		});
	});
	vi.stubGlobal("fetch", fetch);
	const target = { ...input, fromVersion: "1.1.0" };
	await post({ ...target, name: "cooldown-first" });
	await post({ ...target, name: "cooldown-second" });
	expect(fetch.mock.calls.map(([url]) => new URL(url).hostname)).toEqual([
		"registry.npmjs.org",
		"api.github.com",
		"registry.npmjs.org",
	]);
	limit = false;
	now += 121_000;
	expect(
		await (await post({ ...target, name: "cooldown-second" })).json(),
	).toMatchObject({
		incomplete: false,
		entries: [{ version: "1.2.0" }],
	});
});

it("rejects invalid intervals and never follows untrusted repository URLs", async () => {
	const fetch = vi.fn().mockResolvedValueOnce(
		Response.json({
			info: {
				project_urls: { Source: "https://github.com.evil.test/org/demo" },
			},
		}),
	);
	vi.stubGlobal("fetch", fetch);
	for (const patch of [
		{ name: "../demo" },
		{ registry: "git" },
		{ fromVersion: "^1" },
		{ toVersion: "1.0.0" },
	])
		expect((await post({ ...input, ...patch })).status).toBe(400);
	expect(
		await (
			await post({ ...input, registry: "pip", fromVersion: "1.2rc1" })
		).json(),
	).toEqual({
		entries: [],
		sourceUrl: "https://pypi.org/project/demo/#history",
		incomplete: true,
	});
	expect(fetch).toHaveBeenCalledTimes(1);
});

it("honors cancellation before fetching", async () => {
	await expect(getChangelog(input, AbortSignal.abort())).rejects.toMatchObject({
		name: "AbortError",
	});
});

it("does not cache a cancelled lookup for another caller", async () => {
	const controller = new AbortController();
	const target = {
		...input,
		name: "cancelled-changelog",
		fromVersion: "1.1.0",
	};
	const fetch = vi
		.fn()
		.mockImplementationOnce(() => {
			controller.abort();
			return Promise.reject(controller.signal.reason);
		})
		.mockResolvedValueOnce(Response.json(registry))
		.mockResolvedValueOnce(Response.json(releases));
	vi.stubGlobal("fetch", fetch);
	await expect(getChangelog(target, controller.signal)).rejects.toMatchObject({
		name: "AbortError",
	});
	expect(await (await post(target)).json()).toMatchObject({
		incomplete: false,
		entries: [{ version: "1.2.0" }],
	});
	expect(fetch).toHaveBeenCalledTimes(3);
});
