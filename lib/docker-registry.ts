import { addAbortListener } from "node:events";
import pLimit from "p-limit";
import * as z from "zod/v4";
import {
	compareDockerTags,
	dockerTagVersion,
	normalizeDockerRepository,
} from "./docker";
import type { RegistryOutcome } from "./package-services";

const HUB = "https://hub.docker.com";
const PAGE_SIZE = 100;
const MAX_PAGES = 3;
const MAX_BYTES = 1024 * 1024;
const TTL = 300_000;
const limit = pLimit(6);
const cache = new Map<string, { expires: number; tags: string[] }>();
const unavailable = {
	kind: "failed",
	message: "Docker Hub unavailable",
	transient: true,
} as const;
type TagOutcome =
	| Exclude<RegistryOutcome, { kind: "found" }>
	| { kind: "found"; tags: string[] };
type InFlight = {
	controller: AbortController;
	signal: AbortSignal;
	pending: Promise<TagOutcome>;
	callers: number;
};
const inFlight = new Map<string, InFlight>();
const pageSchema = z.object({
	next: z.string().min(1).nullable(),
	results: z.array(z.object({ name: z.string().max(128) })).max(PAGE_SIZE),
});

export function dockerHubUrl(name: string): string | undefined {
	const canonical = normalizeDockerRepository(name);
	if (!canonical) return;
	return canonical.startsWith("library/")
		? `${HUB}/_/${canonical.slice("library/".length)}`
		: `${HUB}/r/${canonical}`;
}

async function readTags(response: Response) {
	if (!response.body) throw new Error("Missing Docker Hub response");
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let bytes = 0;
	let json = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		bytes += value.length;
		if (bytes > MAX_BYTES) {
			await reader.cancel();
			throw new Error("Docker Hub response too large");
		}
		json += decoder.decode(value, { stream: true });
	}
	return pageSchema.parse(JSON.parse(json + decoder.decode()));
}

function latestTag(tags: string[], currentTag?: string) {
	let best: string | undefined;
	for (const tag of tags) {
		if (currentTag === undefined) {
			const version = dockerTagVersion(tag);
			if (version?.parts.length !== 3 || version.variant || version.prefix)
				continue;
		} else if (compareDockerTags(tag, currentTag) === undefined) continue;
		if (!best || compareDockerTags(tag, best) === 1) best = tag;
	}
	return best ?? "unknown";
}

async function fetchTags(
	canonical: string,
	signal: AbortSignal,
): Promise<TagOutcome> {
	const [namespace, repository] = canonical.split("/");
	signal.throwIfAborted();
	const tags: string[] = [];
	for (let page = 1; page <= MAX_PAGES; page++) {
		// The pagination link only indicates whether another page exists.
		const response = await fetch(
			`${HUB}/v2/namespaces/${namespace}/repositories/${repository}/tags?page_size=${PAGE_SIZE}&page=${page}`,
			{
				signal,
				cache: "no-store",
				redirect: "error",
				headers: { Accept: "application/json" },
			},
		);
		if (!response.ok) {
			await response.body?.cancel();
			if (page === 1 && [401, 403, 404].includes(response.status))
				return { kind: "not-found" };
			return unavailable;
		}
		const data = await readTags(response);
		tags.push(...data.results.map(({ name }) => name));
		if (!data.next) break;
	}
	signal.throwIfAborted();
	if (cache.size >= 128 && !cache.has(canonical))
		cache.delete(cache.keys().next().value ?? "");
	cache.set(canonical, { tags, expires: Date.now() + TTL });
	return { kind: "found", tags };
}

export async function lookupDockerHub(
	name: string,
	currentTag?: string,
	parent?: AbortSignal,
): Promise<RegistryOutcome> {
	const canonical = normalizeDockerRepository(name);
	if (!canonical) return { kind: "not-found" };
	if (parent?.aborted) return unavailable;
	if (currentTag !== undefined && !dockerTagVersion(currentTag))
		return { kind: "found", info: { latestVersion: "unknown" } };
	const saved = cache.get(canonical);
	if (saved && saved.expires > Date.now())
		return {
			kind: "found",
			info: { latestVersion: latestTag(saved.tags, currentTag) },
		};

	let shared = inFlight.get(canonical);
	if (!shared || shared.signal.aborted) {
		if (limit.pendingCount >= 24) return unavailable;
		const controller = new AbortController();
		const signal = AbortSignal.any([
			controller.signal,
			AbortSignal.timeout(8000),
		]);
		const pending = limit(() => fetchTags(canonical, signal))
			.catch(() => unavailable)
			.finally(() => {
				if (inFlight.get(canonical)?.controller === controller)
					inFlight.delete(canonical);
			});
		shared = { controller, signal, pending, callers: 0 };
		inFlight.set(canonical, shared);
	}
	shared.callers++;
	const signal = parent
		? AbortSignal.any([shared.signal, parent])
		: shared.signal;
	const cancellation = Promise.withResolvers<typeof unavailable>();
	using _abort = addAbortListener(signal, () =>
		cancellation.resolve(unavailable),
	);
	try {
		const outcome = await Promise.race([shared.pending, cancellation.promise]);
		return outcome.kind === "found"
			? {
					kind: "found",
					info: { latestVersion: latestTag(outcome.tags, currentTag) },
				}
			: outcome;
	} finally {
		shared.callers--;
		if (shared.callers === 0 && inFlight.get(canonical) === shared) {
			inFlight.delete(canonical);
			shared.controller.abort();
		}
	}
}
