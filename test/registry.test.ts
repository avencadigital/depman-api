// Exercises the Registry lookup module through its public interface only.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { MAX_CONCURRENT_REQUESTS } from "@/lib/constants";
import { getPackage, getPackages } from "@/lib/package-services";
import { registryFetch, resetState } from "./helpers";

beforeAll(() => {
	vi.stubGlobal("fetch", registryFetch);
});
afterAll(() => {
	vi.unstubAllGlobals();
});
beforeEach(resetState);

// A fetch that never resolves until the request is aborted.
const hangingFetch = vi.fn(
	(_url: string, init?: RequestInit) =>
		new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () =>
				reject(init.signal?.reason),
			);
		}),
);

describe("getPackage", () => {
	it("maps npm, PyPI and pub responses to found outcomes", async () => {
		const npm = await getPackage("hono", "npm");
		expect(npm).toMatchObject({
			kind: "found",
			info: {
				latestVersion: "4.13.7",
				homepage: "https://hono.dev",
				metadata: { license: "MIT" },
			},
		});
		expect(await getPackage("requests", "pip")).toMatchObject({
			kind: "found",
			info: { latestVersion: "2.33.0", metadata: { license: "Apache-2.0" } },
		});
		expect(await getPackage("provider", "pub")).toMatchObject({
			kind: "found",
			info: { latestVersion: "6.1.5" },
		});
	});

	it("maps deprecation notices with their scope and replacement", async () => {
		const npm = await getPackage("request", "npm");
		expect(npm.kind === "found" && npm.info.metadata).toMatchObject({
			deprecated: "request has been deprecated",
			deprecationScope: "latest",
		});
		const pub = await getPackage("pedantic", "pub");
		expect(pub.kind === "found" && pub.info.metadata).toMatchObject({
			deprecated: true,
			deprecationScope: "package",
			replacedBy: "lints",
		});
		// No notice means no deprecation fields at all.
		const provider = await getPackage("provider", "pub");
		expect(
			provider.kind === "found" && provider.info.metadata,
		).not.toHaveProperty("deprecationScope");
	});

	it("handles npm root notices, explicit false and malformed values", async () => {
		const metadataOf = async (name: string, manager: "npm" | "pub") => {
			const outcome = await getPackage(name, manager);
			return outcome.kind === "found" ? outcome.info.metadata : "not found";
		};
		expect(await metadataOf("root-deprecated", "npm")).toEqual({
			deprecated: "use something else",
			deprecationScope: "package",
		});
		// Neither case may leak deprecation fields.
		for (const [name, manager] of [
			["undeprecated-latest", "npm"],
			["malformed-deprecated", "npm"],
			["renamed", "pub"],
		] as const) {
			const metadata = await metadataOf(name, manager);
			expect(metadata).not.toBe("not found");
			expect(metadata || {}).not.toHaveProperty("deprecated");
			expect(metadata || {}).not.toHaveProperty("deprecationScope");
			expect(metadata || {}).not.toHaveProperty("replacedBy");
		}
	});

	it("returns not-found for a 404 and caches it", async () => {
		expect(await getPackage("nope-nope", "npm")).toEqual({ kind: "not-found" });
		expect(await getPackage("nope-nope", "npm")).toEqual({ kind: "not-found" });
		expect(registryFetch).toHaveBeenCalledTimes(1);
	});

	it("shares the cache between PyPI spellings of one name", async () => {
		await getPackage("requests", "pip");
		expect((await getPackage("REQUESTS", "pip")).kind).toBe("found");
		expect(registryFetch).toHaveBeenCalledTimes(1);
	});

	it("does not cache an abort and stops without retrying", async () => {
		hangingFetch.mockClear();
		vi.stubGlobal("fetch", hangingFetch);
		const controller = new AbortController();
		const pending = getPackage("hono", "npm", { signal: controller.signal });
		await vi.waitFor(() => expect(hangingFetch).toHaveBeenCalledTimes(1));
		controller.abort();
		expect(await pending).toEqual({
			kind: "failed",
			message: "Request aborted",
			transient: true,
		});
		expect(hangingFetch).toHaveBeenCalledTimes(1);

		// Already-aborted deadline: no request at all.
		const aborted = await getPackage("react", "npm", {
			signal: controller.signal,
		});
		expect(aborted).toMatchObject({ kind: "failed", transient: true });
		expect(hangingFetch).toHaveBeenCalledTimes(1);

		vi.stubGlobal("fetch", registryFetch);
		expect((await getPackage("hono", "npm")).kind).toBe("found");
		expect(
			await getPackage("hono", "npm", { signal: controller.signal }),
		).toMatchObject({
			kind: "failed",
			message: "Request aborted",
			transient: true,
		});
	});
});

describe("getPackages", () => {
	it("starts interactive lookups before a large analysis drains", async () => {
		const batch = Array.from({ length: 500 }, (_, i) => ({
			name: `batch-${i}`,
			manager: "npm" as const,
		}));
		const busy = getPackages(batch);
		const single = getPackage("hono", "npm");
		const small = getPackages([{ name: "react", manager: "npm" }]);
		await Promise.all([busy, single, small]);
		const index = registryFetch.mock.calls.findIndex(([url]) =>
			String(url).endsWith("/hono"),
		);
		expect(index).toBe(MAX_CONCURRENT_REQUESTS);
		expect(registryFetch.mock.calls[MAX_CONCURRENT_REQUESTS + 1][0]).toBe(
			"https://registry.npmjs.org/react",
		);
	});

	it("deduplicates normalized PyPI names and isolates waiter cancellation", async () => {
		const first = new AbortController();
		const release = Promise.withResolvers<Response>();
		registryFetch.mockImplementationOnce(() => release.promise);
		const a = getPackage("foo_bar", "pip", { signal: first.signal });
		const b = getPackages([{ name: "Foo.Bar", manager: "pip" }]);
		await Promise.resolve();
		first.abort();
		expect(await a).toMatchObject({ message: "Request aborted" });
		release.resolve(Response.json({ info: { version: "3.0" } }));
		expect(await b).toMatchObject([
			{ kind: "found", info: { latestVersion: "3.0" } },
		]);
		expect((await getPackage("foo-bar", "pip")).kind).toBe("found");
		expect(registryFetch).toHaveBeenCalledTimes(1);
	});

	it("aborts the shared fetch only after its last waiter leaves", async () => {
		hangingFetch.mockClear();
		vi.stubGlobal("fetch", hangingFetch);
		try {
			const a = new AbortController();
			const b = new AbortController();
			const one = getPackage("hono", "npm", { signal: a.signal });
			const two = getPackage("hono", "npm", { signal: b.signal });
			await vi.waitFor(() => expect(hangingFetch).toHaveBeenCalledTimes(1));
			const upstream = hangingFetch.mock.calls[0][1]?.signal;
			a.abort();
			await one;
			expect(upstream?.aborted).toBe(false);
			b.abort();
			await two;
			expect(upstream?.aborted).toBe(true);
		} finally {
			vi.stubGlobal("fetch", registryFetch);
		}
		expect((await getPackage("hono", "npm")).kind).toBe("found");
	});

	it("expires a 520 after 30 seconds without immediately retrying", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			registryFetch.mockResolvedValueOnce(new Response(null, { status: 520 }));
			expect(await getPackage("hono", "npm")).toMatchObject({
				kind: "failed",
				transient: true,
			});
			vi.setSystemTime(Date.now() + 29_000);
			expect((await getPackage("hono", "npm")).kind).toBe("failed");
			expect(registryFetch).toHaveBeenCalledTimes(1);
			vi.setSystemTime(Date.now() + 2_000);
			expect((await getPackage("hono", "npm")).kind).toBe("found");
		} finally {
			vi.useRealTimers();
		}
	});

	it("shares the limit and cancels queued calls without waiting for another batch", async () => {
		const active = new AbortController();
		const queued = new AbortController();
		const batch = Array.from({ length: MAX_CONCURRENT_REQUESTS }, (_, i) => ({
			name: `pkg-${i}`,
			manager: "npm" as const,
		}));
		hangingFetch.mockClear();
		vi.stubGlobal("fetch", hangingFetch);
		const busy = getPackages(batch, { signal: active.signal });
		try {
			await vi.waitFor(() =>
				expect(hangingFetch).toHaveBeenCalledTimes(batch.length),
			);
			const single = getPackage("hono", "npm", { signal: queued.signal });
			const pending = getPackages(batch, { signal: queued.signal });
			await Promise.resolve();
			expect(hangingFetch).toHaveBeenCalledTimes(batch.length);
			queued.abort();
			expect(await single).toMatchObject({ message: "Request aborted" });
			expect(await pending).toEqual(
				batch.map(() => ({
					kind: "failed",
					message: "Request aborted",
					transient: true,
				})),
			);
		} finally {
			active.abort();
			await busy;
			vi.stubGlobal("fetch", registryFetch);
		}
		expect((await getPackage("hono", "npm")).kind).toBe("found");
		expect(registryFetch).toHaveBeenCalledTimes(1);
	});

	it("times out and retries when headers arrive but the response body stalls", async () => {
		vi.useFakeTimers();
		const stalled = vi.fn(
			async (_url: string, init: RequestInit) =>
				new Response(
					new ReadableStream({
						start(controller) {
							init.signal?.addEventListener("abort", () =>
								controller.error(init.signal?.reason),
							);
						},
					}),
				),
		);
		vi.stubGlobal("fetch", stalled);
		try {
			const result = getPackages([{ name: "slow", manager: "npm" }]);
			await vi.runAllTimersAsync();
			expect(await result).toEqual([
				{ kind: "failed", message: "Request timeout", transient: true },
			]);
			expect(stalled).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
			vi.stubGlobal("fetch", registryFetch);
		}
	});

	it("keeps input order and caches transient failures only briefly", async () => {
		const batch = [
			{ name: "broken-pkg", manager: "npm" as const },
			{ name: "hono", manager: "npm" as const },
		];
		const first = await getPackages(batch);
		expect(first[0]).toEqual({
			kind: "failed",
			message: "HTTP error! status: 503",
			transient: true,
		});
		expect(first[1].kind).toBe("found");

		registryFetch.mockClear();
		await getPackages(batch);
		expect(registryFetch).not.toHaveBeenCalled();

		// Past the short TTL the registry is asked again (2 attempts); hono
		// is still cached.
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			vi.setSystemTime(Date.now() + 31_000);
			await getPackages(batch);
		} finally {
			vi.useRealTimers();
		}
		expect(registryFetch).toHaveBeenCalledTimes(2);
	});
});
