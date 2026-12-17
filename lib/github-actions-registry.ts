import { addAbortListener } from "node:events";
import pLimit from "p-limit";
import * as z from "zod/v4";
import { normalizeGitHubAction } from "./github-actions";
import { reserveGitHubRequest } from "./github-api";

export { selectGitHubActionTag } from "./github-actions";

const ORIGIN = "https://api.github.com";
const PAGE_SIZE = 100;
const MAX_PAGES = 3;
const MAX_RESPONSE_BYTES = 256 * 1024;
const CACHE_TTL = 300_000;
const NEGATIVE_CACHE_TTL = 60_000;
const CACHE_SIZE = 128;
const RATE_LIMIT_FALLBACK = 60_000;
const limit = pLimit(4);
type CacheResult = string[] | "not-found" | "pagination-limit";
const cache = new Map<string, { expires: number; result: CacheResult }>();
const inFlight = new Map<string, InFlight>();
let rateLimitedUntil = 0;
const tagPage = z
	.array(z.object({ name: z.string().max(1024) }))
	.max(PAGE_SIZE);

interface InFlight {
	controller: AbortController;
	signal: AbortSignal;
	pending: Promise<string[]>;
	callers: number;
}

export class GitHubActionNotFoundError extends Error {
	constructor() {
		super("GitHub Actions repository not found");
	}
}

export class GitHubActionRegistryError extends Error {
	constructor() {
		super("GitHub Actions registry unavailable");
	}
}

function cacheResult(repository: string, result: CacheResult) {
	if (cache.size >= CACHE_SIZE && !cache.has(repository))
		cache.delete(cache.keys().next().value ?? "");
	const ttl = Array.isArray(result) ? CACHE_TTL : NEGATIVE_CACHE_TTL;
	cache.set(repository, { result, expires: Date.now() + ttl });
}

async function readText(response: Response, maxBytes: number) {
	if (!response.body) throw new GitHubActionRegistryError();
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let bytes = 0;
	let text = "";
	for (;;) {
		const { value, done } = await reader.read();
		if (done) break;
		bytes += value.length;
		if (bytes > maxBytes) {
			await reader.cancel();
			throw new GitHubActionRegistryError();
		}
		text += decoder.decode(value, { stream: true });
	}
	return text + decoder.decode();
}

async function backOffIfRateLimited(response: Response) {
	const now = Date.now();
	const retryAfter = response.headers.get("retry-after");
	const exhausted = response.headers.get("x-ratelimit-remaining") === "0";
	const reset = exhausted
		? Number(response.headers.get("x-ratelimit-reset")) * 1000
		: 0;
	const retryAt = retryAfter
		? /^\d+$/.test(retryAfter)
			? now + Number(retryAfter) * 1000
			: Date.parse(retryAfter)
		: 0;
	let rateLimited = exhausted || response.status === 429;
	if (response.status === 403 && !rateLimited) {
		rateLimited = retryAfter !== null;
		if (!rateLimited && response.body) {
			const body = await readText(response, 8192).catch(() => "");
			rateLimited = /\brate limit(?:ed| exceeded)?\b/i.test(body);
		}
	}
	if (rateLimited) {
		const retry = Number.isFinite(retryAt) ? retryAt : 0;
		const window = Number.isFinite(reset) ? reset : 0;
		const until = Math.max(retry, window);
		rateLimitedUntil = Math.max(
			rateLimitedUntil,
			until > now ? until : now + RATE_LIMIT_FALLBACK,
		);
	}
}

async function fetchTags(repository: string, signal: AbortSignal) {
	const tags: string[] = [];
	for (let page = 1; page <= MAX_PAGES; page++) {
		signal.throwIfAborted();
		if (Date.now() < rateLimitedUntil) throw new GitHubActionRegistryError();
		reserveGitHubRequest("actions");
		const response = await fetch(
			`${ORIGIN}/repos/${repository}/tags?per_page=${PAGE_SIZE}&page=${page}`,
			{
				signal,
				cache: "no-store",
				credentials: "omit",
				redirect: "error",
				referrerPolicy: "no-referrer",
				headers: {
					Accept: "application/vnd.github+json",
					"X-GitHub-Api-Version": "2026-03-10",
				},
			},
		);
		await backOffIfRateLimited(response);
		if (!response.ok) {
			if (!response.bodyUsed) await response.body?.cancel();
			signal.throwIfAborted();
			if (page === 1 && response.status === 404) {
				cacheResult(repository, "not-found");
				throw new GitHubActionNotFoundError();
			}
			throw new GitHubActionRegistryError();
		}
		const body = await readText(response, MAX_RESPONSE_BYTES);
		tags.push(...tagPage.parse(JSON.parse(body)).map(({ name }) => name));
		// The link may point anywhere. Use it only as a pagination indicator.
		if (!/;\s*rel="next"/.test(response.headers.get("link") ?? "")) break;
		if (page === MAX_PAGES) {
			signal.throwIfAborted();
			cacheResult(repository, "pagination-limit");
			throw new GitHubActionRegistryError();
		}
	}
	signal.throwIfAborted();
	cacheResult(repository, tags);
	return tags;
}

export async function fetchGitHubActionTags(
	name: string,
	parent?: AbortSignal,
): Promise<string[]> {
	const canonical = normalizeGitHubAction(name);
	if (!canonical) throw new GitHubActionNotFoundError();
	if (parent?.aborted) throw new GitHubActionRegistryError();
	const repository = canonical.split("/", 2).join("/");
	const saved = cache.get(repository);
	if (saved && saved.expires > Date.now()) {
		if (saved.result === "not-found") throw new GitHubActionNotFoundError();
		if (saved.result === "pagination-limit")
			throw new GitHubActionRegistryError();
		return [...saved.result];
	}
	let shared = inFlight.get(repository);
	if (!shared || shared.signal.aborted) {
		if (Date.now() < rateLimitedUntil || limit.pendingCount >= 24)
			throw new GitHubActionRegistryError();
		const controller = new AbortController();
		const signal = AbortSignal.any([
			controller.signal,
			AbortSignal.timeout(8000),
		]);
		const pending = limit(() => fetchTags(repository, signal))
			.catch((error: unknown) => {
				if (error instanceof GitHubActionNotFoundError) throw error;
				throw new GitHubActionRegistryError();
			})
			.finally(() => {
				if (inFlight.get(repository)?.controller === controller)
					inFlight.delete(repository);
			});
		shared = { controller, signal, pending, callers: 0 };
		inFlight.set(repository, shared);
	}
	shared.callers++;
	const cancelled = Promise.withResolvers<never>();
	const signal = parent
		? AbortSignal.any([parent, shared.signal])
		: shared.signal;
	using _abort = addAbortListener(signal, () =>
		cancelled.reject(new GitHubActionRegistryError()),
	);
	try {
		return [...(await Promise.race([shared.pending, cancelled.promise]))];
	} finally {
		shared.callers--;
		if (shared.callers === 0 && inFlight.get(repository) === shared) {
			inFlight.delete(repository);
			shared.controller.abort();
		}
	}
}
