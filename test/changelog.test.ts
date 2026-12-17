import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { app } from "@/lib/app";
import { getChangelog } from "@/lib/changelog";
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

it("uses one GitHub budget across REST, MCP, packages and simultaneous requests", async () => {
	const fetch = vi.fn(async (url: string) =>
		url.includes("api.github.com")
			? Response.json(releases)
			: Response.json(registry),
	);
	vi.stubGlobal("fetch", fetch);
	const target = { ...input, fromVersion: "1.1.0" };
	await Promise.all(
		Array.from({ length: 60 }, (_, index) =>
			post({ ...target, name: `budget-test-${index}` }),
		),
	);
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
