import { afterEach, describe, expect, it, vi } from "vitest";
import {
	fetchGitHubActionTags,
	GitHubActionNotFoundError,
	GitHubActionRegistryError,
	selectGitHubActionTag,
} from "../lib/github-actions-registry";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function page(tags: string[], link?: string) {
	return Response.json(
		tags.map((name) => ({ name })),
		{ headers: link ? { link } : undefined },
	);
}

describe("GitHub Actions registry", () => {
	it("queries only GitHub with the repository and no credentials, following fixed pagination", async () => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(
				page(["v5", "v4.2.2"], '<https://private.test/token>; rel="next"'),
			)
			.mockResolvedValueOnce(page(["v4", "v4.2.1"]));
		vi.stubGlobal("fetch", fetch);
		const tags = await fetchGitHubActionTags("Public-Org/Tool/private/Subpath");
		expect(selectGitHubActionTag(tags, "v4")).toBe("v5");
		expect(selectGitHubActionTag(tags, "v4.2.1")).toBe("v4.2.2");
		tags.push("v99");
		expect(
			await fetchGitHubActionTags("public-org/tool/Another"),
		).not.toContain("v99");
		expect(fetch.mock.calls.map(([url]) => url)).toEqual([
			"https://api.github.com/repos/public-org/tool/tags?per_page=100&page=1",
			"https://api.github.com/repos/public-org/tool/tags?per_page=100&page=2",
		]);
		for (const [, init] of fetch.mock.calls) {
			expect(init).toMatchObject({
				credentials: "omit",
				redirect: "error",
				referrerPolicy: "no-referrer",
			});
			expect(new Headers(init?.headers).has("Authorization")).toBe(false);
			expect(new Headers(init?.headers).has("Cookie")).toBe(false);
		}
	});

	it("rejects invalid repository names before fetching", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>();
		vi.stubGlobal("fetch", fetch);
		await expect(
			fetchGitHubActionTags("host.invalid/owner/repo"),
		).rejects.toBeInstanceOf(GitHubActionNotFoundError);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("caches the pagination limit error briefly and retries after it expires", async () => {
		const now = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);
		const next = '<https://api.github.com/another>; rel="next"';
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(page(["v1"], next))
			.mockResolvedValueOnce(page([], next))
			.mockResolvedValueOnce(page([], next))
			.mockResolvedValueOnce(page(["v2"]));
		vi.stubGlobal("fetch", fetch);
		await expect(
			fetchGitHubActionTags("public-org/large"),
		).rejects.toBeInstanceOf(GitHubActionRegistryError);
		expect(fetch).toHaveBeenCalledTimes(3);
		clock.mockReturnValue(now + 59_999);
		await expect(
			fetchGitHubActionTags("Public-Org/Large/subpath"),
		).rejects.toBeInstanceOf(GitHubActionRegistryError);
		expect(fetch).toHaveBeenCalledTimes(3);
		clock.mockReturnValue(now + 60_000);
		await expect(fetchGitHubActionTags("public-org/large")).resolves.toEqual([
			"v2",
		]);
		expect(fetch).toHaveBeenCalledTimes(4);
	});

	it("reports an ordinary forbidden response without cooling down other repositories", async () => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(
				new Response("private error detail", { status: 403 }),
			)
			.mockResolvedValueOnce(page(["v1"]));
		vi.stubGlobal("fetch", fetch);
		await expect(
			fetchGitHubActionTags("public-org/forbidden"),
		).rejects.toBeInstanceOf(GitHubActionRegistryError);
		await expect(fetchGitHubActionTags("public-org/public")).resolves.toEqual([
			"v1",
		]);
	});

	it.each([
		{
			key: "reset",
			status: 403,
			body: "primary rate limit",
			headers: new Headers({
				"x-ratelimit-remaining": "0",
				"x-ratelimit-reset": "100",
			}),
			until: 100_000,
		},
		{
			key: "retry",
			status: 429,
			body: "too many requests",
			headers: new Headers({ "retry-after": "90" }),
			until: 91_000,
		},
		{
			key: "secondary",
			status: 403,
			body: "You have exceeded a secondary rate limit",
			headers: new Headers(),
			until: 61_000,
		},
		{
			key: "fallback",
			status: 429,
			body: "too many requests",
			headers: new Headers(),
			until: 61_000,
		},
	] as const)(
		"shares the $key cooldown across repositories while serving cached tags",
		async ({ key, status, body, headers, until }) => {
			vi.resetModules();
			const registry = await import("../lib/github-actions-registry");
			const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
			const fetch = vi
				.fn<typeof globalThis.fetch>()
				.mockResolvedValueOnce(page(["v1"]))
				.mockResolvedValueOnce(new Response(body, { status, headers }))
				.mockResolvedValueOnce(page(["v2"]));
			vi.stubGlobal("fetch", fetch);
			await expect(
				registry.fetchGitHubActionTags(`cached-org/${key}`),
			).resolves.toEqual(["v1"]);
			await expect(
				registry.fetchGitHubActionTags(`limited-org/${key}`),
			).rejects.toBeInstanceOf(registry.GitHubActionRegistryError);
			clock.mockReturnValue(until - 1);
			await expect(
				registry.fetchGitHubActionTags(`other-org/${key}`),
			).rejects.toBeInstanceOf(registry.GitHubActionRegistryError);
			await expect(
				registry.fetchGitHubActionTags(`cached-org/${key}`),
			).resolves.toEqual(["v1"]);
			expect(fetch).toHaveBeenCalledTimes(2);
			clock.mockReturnValue(until);
			await expect(
				registry.fetchGitHubActionTags(`other-org/${key}`),
			).resolves.toEqual(["v2"]);
		},
	);

	it("caches 404 briefly without exposing response details", async () => {
		const now = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(
				new Response("private error detail", { status: 404 }),
			)
			.mockResolvedValueOnce(page(["v1"]));
		vi.stubGlobal("fetch", fetch);
		await expect(fetchGitHubActionTags("public-org/missing")).rejects.toThrow(
			new GitHubActionNotFoundError(),
		);
		await expect(
			fetchGitHubActionTags("Public-Org/Missing/subpath"),
		).rejects.toBeInstanceOf(GitHubActionNotFoundError);
		expect(fetch).toHaveBeenCalledTimes(1);
		clock.mockReturnValue(now + 60_000);
		await expect(fetchGitHubActionTags("public-org/missing")).resolves.toEqual([
			"v1",
		]);
	});

	it("rejects an oversized response", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("a".repeat(256 * 1024 + 1))),
		);
		await expect(
			fetchGitHubActionTags("public-org/oversized"),
		).rejects.toBeInstanceOf(GitHubActionRegistryError);
	});

	it("shares concurrent lookups without cancelling other callers", async () => {
		const request = Promise.withResolvers<Response>();
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockReturnValue(request.promise);
		vi.stubGlobal("fetch", fetch);
		const controller = new AbortController();
		const first = fetchGitHubActionTags(
			"public-org/shared/one",
			controller.signal,
		);
		const second = fetchGitHubActionTags("public-org/shared/two");
		controller.abort();
		await expect(first).rejects.toBeInstanceOf(GitHubActionRegistryError);
		expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
		request.resolve(page(["v1", "v2"]));
		await expect(second).resolves.toEqual(["v1", "v2"]);
		expect(fetch).toHaveBeenCalledTimes(1);
	});
});
