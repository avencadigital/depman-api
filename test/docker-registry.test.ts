import { afterEach, expect, it, vi } from "vitest";
import { dockerHubUrl, lookupDockerHub } from "@/lib/docker-registry";

afterEach(() => vi.unstubAllGlobals());

it("shares a source lookup across variants without cancelling remaining callers", async () => {
	const deferred = Promise.withResolvers<Response>();
	const fetch = vi
		.fn<(_url: string, options: RequestInit) => Promise<Response>>()
		.mockReturnValue(deferred.promise);
	vi.stubGlobal("fetch", fetch);
	const controller = new AbortController();
	const first = lookupDockerHub("demo-shared", "1.0", controller.signal);
	const second = lookupDockerHub("docker.io/library/demo-shared", "1.0-alpine");
	await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
	controller.abort();
	expect(await first).toMatchObject({ kind: "failed", transient: true });
	expect(fetch.mock.calls[0][1].signal?.aborted).toBe(false);
	deferred.resolve(page(["2.0", "3.0-alpine"]));
	expect(await second).toEqual({
		kind: "found",
		info: { latestVersion: "3.0-alpine" },
	});
	expect(fetch).toHaveBeenCalledOnce();
});

function page(tags: string[], next: string | null = null) {
	return Response.json({ next, results: tags.map((name) => ({ name })) });
}

it("resolves Docker Hub aliases, constrains pagination and reuses the repository cache across tags", async () => {
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(
			page(
				["latest", "30.1.4", "22-alpine", "24-bookworm", "25-alpine-rc1"],
				"https://malicious.example/next",
			),
		)
		.mockResolvedValueOnce(
			page(
				["23-alpine", "25-alpine", "25.2-alpine"],
				"https://malicious.example/next",
			),
		)
		.mockResolvedValueOnce(
			page(["24-alpine", "100.1.2-rc1"], "https://malicious.example/next"),
		);
	vi.stubGlobal("fetch", fetch);
	expect(
		await lookupDockerHub("index.docker.io/demo-aliases", "20-alpine"),
	).toEqual({ kind: "found", info: { latestVersion: "25-alpine" } });
	expect(await lookupDockerHub("library/demo-aliases", "20-bookworm")).toEqual({
		kind: "found",
		info: { latestVersion: "24-bookworm" },
	});
	expect(await lookupDockerHub("demo-aliases")).toEqual({
		kind: "found",
		info: { latestVersion: "30.1.4" },
	});
	expect(fetch.mock.calls.map(([url]) => url)).toEqual(
		[1, 2, 3].map(
			(i) =>
				`https://hub.docker.com/v2/namespaces/library/repositories/demo-aliases/tags?page_size=100&page=${i}`,
		),
	);
	for (const [, options] of fetch.mock.calls) {
		expect(options).toMatchObject({
			redirect: "error",
			cache: "no-store",
			headers: { Accept: "application/json" },
		});
	}
	expect(dockerHubUrl("library/demo-aliases")).toBe(
		"https://hub.docker.com/_/demo-aliases",
	);
	expect(dockerHubUrl("example/team")).toBe(
		"https://hub.docker.com/r/example/team",
	);
});

it("does not query opaque tags, private hosts, or cancelled lookups", async () => {
	const fetch = vi.fn();
	vi.stubGlobal("fetch", fetch);
	expect(await lookupDockerHub("library/demo-latest", "latest")).toEqual({
		kind: "found",
		info: { latestVersion: "unknown" },
	});
	expect(await lookupDockerHub("private.example/demo", "1.0")).toEqual({
		kind: "not-found",
	});
	expect(
		await lookupDockerHub("demo-cancelled", "1.0", AbortSignal.abort()),
	).toMatchObject({ kind: "failed", transient: true });
	expect(fetch).not.toHaveBeenCalled();
});

it("keeps missing or inaccessible repositories distinct from transient rate limits", async () => {
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(new Response(null, { status: 404 }))
		.mockResolvedValueOnce(new Response(null, { status: 403 }))
		.mockResolvedValueOnce(new Response(null, { status: 429 }))
		.mockResolvedValueOnce(page(["2.0"]));
	vi.stubGlobal("fetch", fetch);
	expect(await lookupDockerHub("demo-missing", "1.0")).toEqual({
		kind: "not-found",
	});
	expect(await lookupDockerHub("demo-blocked", "1.0")).toEqual({
		kind: "not-found",
	});
	expect(await lookupDockerHub("demo-limited", "1.0")).toMatchObject({
		kind: "failed",
		transient: true,
	});
	expect(await lookupDockerHub("demo-limited", "1.0")).toEqual({
		kind: "found",
		info: { latestVersion: "2.0" },
	});
});

it("fails closed on malformed or oversized Docker Hub responses", async () => {
	const cancel = vi.fn();
	const huge = new ReadableStream({
		start(stream) {
			stream.enqueue(new Uint8Array(1024 * 1024 + 1));
		},
		cancel,
	});
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(
			Response.json({ next: null, results: [{ tag: "9.9" }] }),
		)
		.mockResolvedValueOnce(new Response(huge));
	vi.stubGlobal("fetch", fetch);
	expect(await lookupDockerHub("demo-malformed", "1.0")).toMatchObject({
		kind: "failed",
	});
	expect(await lookupDockerHub("demo-oversized", "1.0")).toMatchObject({
		kind: "failed",
	});
	expect(cancel).toHaveBeenCalledOnce();
});
