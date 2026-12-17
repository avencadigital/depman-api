import * as pep440 from "@renovatebot/pep440";
import * as semver from "semver";
import * as z from "zod/v4";
import {
	CRATES_USER_AGENT,
	MAX_PACKAGE_NAME_LENGTH,
	PACKAGE_NAME_PATTERNS,
	REGISTRY_API_URLS,
	REGISTRY_WEB_URLS,
} from "./constants";
import { waitForCratesApi } from "./crates-api";
import { cargoRelease } from "./version-utils";

const version = z.string().min(1).max(128);
export const changelogInput = z.strictObject({
	registry: z.enum(["npm", "pip", "pub", "cargo"]),
	name: z.string().max(214),
	fromVersion: version,
	toVersion: version,
});
export const changelogOutput = z.object({
	entries: z.array(
		z.object({
			version: z.string(),
			title: z.string(),
			body: z.string(),
			url: z.string(),
		}),
	),
	sourceUrl: z.string().optional(),
	incomplete: z.boolean(),
});
type Result = z.infer<typeof changelogOutput>;
type Input = z.infer<typeof changelogInput>;
const cache = new Map<string, { expires: number; result: Result }>();
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const SUCCESS_TTL = 600_000;
const FAILURE_TTL = 30_000;
const GITHUB_WINDOW = 60 * 60_000;
const GITHUB_REQUEST_LIMIT = 60;
const githubRequests: number[] = [];
let githubBlockedUntil = 0;

class SourceTooLarge extends Error {}

function reserveGitHubRequest() {
	const now = Date.now();
	while (githubRequests.length && githubRequests[0] <= now - GITHUB_WINDOW)
		githubRequests.shift();
	if (now < githubBlockedUntil || githubRequests.length >= GITHUB_REQUEST_LIMIT)
		throw new Error("GitHub request budget exhausted");
	githubRequests.push(now);
}

function recordGitHubLimit(response: Response) {
	const remaining = response.headers.get("x-ratelimit-remaining");
	const retryAfter = response.headers.get("retry-after");
	if (
		remaining !== "0" &&
		response.status !== 429 &&
		!(response.status === 403 && retryAfter)
	)
		return;
	const now = Date.now();
	const reset =
		remaining === "0"
			? Number(response.headers.get("x-ratelimit-reset")) * 1000
			: 0;
	const retry =
		retryAfter && /^\d+$/.test(retryAfter)
			? now + Number(retryAfter) * 1000
			: Date.parse(retryAfter ?? "");
	const retryUntil = Math.max(reset || 0, retry || 0);
	githubBlockedUntil = Math.max(
		githubBlockedUntil,
		retryUntil > now ? Math.min(retryUntil, now + GITHUB_WINDOW) : now + 60_000,
	);
}

async function read(
	url: string,
	signal: AbortSignal,
	{
		github = false,
		markdown = false,
		accept = "application/json",
		crates = false,
	} = {},
) {
	signal.throwIfAborted();
	if (github) reserveGitHubRequest();
	const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
	if (crates) await waitForCratesApi(requestSignal);
	const response = await fetch(url, {
		redirect: "error",
		cache: "no-store",
		signal: requestSignal,
		headers: {
			Accept: markdown ? "application/vnd.github.raw+json" : accept,
			...(crates && { "User-Agent": CRATES_USER_AGENT }),
		},
	});
	if (github) recordGitHubLimit(response);
	const reader = response.body?.getReader();
	if (!response.ok || !reader) {
		await reader?.cancel();
		throw new Error("Source unavailable");
	}
	const chunks: Uint8Array[] = [];
	let size = 0;
	let truncated = false;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		const remaining = MAX_RESPONSE_BYTES - size;
		if (value.length > remaining) {
			await reader.cancel();
			if (!markdown) throw new SourceTooLarge("Response too large");
			chunks.push(value.slice(0, remaining));
			truncated = true;
			break;
		}
		chunks.push(value);
		size += value.length;
	}
	return { text: Buffer.concat(chunks).toString(), truncated };
}

async function json(
	url: string,
	signal: AbortSignal,
	options?: Parameters<typeof read>[2],
): Promise<unknown> {
	return JSON.parse((await read(url, signal, options)).text);
}

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function metadata(registry: Input["registry"], data: Record<string, unknown>) {
	if (registry === "pip") {
		const links = record(record(data.info).project_urls);
		return {
			repo: links.Repository ?? links.Source ?? links.GitHub,
			versions: Object.keys(record(data.releases)),
		};
	}
	if (registry === "pub") {
		return {
			repo: record(record(data.latest).pubspec).repository,
			versions: Array.isArray(data.versions)
				? data.versions.map((v) => record(v).version)
				: [],
		};
	}
	if (registry === "cargo") {
		const crate = record(data.crate);
		const versions = Array.isArray(data.versions)
			? data.versions.map((release) => record(release).num)
			: [];
		return {
			repo: crate.repository,
			versions,
			partial:
				typeof crate.num_versions === "number" &&
				crate.num_versions !== versions.length,
		};
	}
	return {
		repo: record(data.repository).url ?? data.repository,
		versions: Object.keys(record(data.versions)),
	};
}

function githubPath(repo: unknown) {
	if (typeof repo !== "string") return;
	const match =
		/^(?:git\+)?https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9_-][a-z0-9_.-]*?)(?:\.git)?\/?$/i.exec(
			repo,
		);
	return match?.[1];
}

function cargoTag(tag: string) {
	const match = /^([a-z][a-z0-9_-]{0,63})-v?(\d+\.\d+\.\d+[^\s]*)$/i.exec(tag);
	if (!match || match[2].length > 128 || !cargoRelease(match[2])) return;
	return { crate: match[1], version: match[2] };
}

async function registryMetadata(
	{ registry, name, toVersion }: Input,
	signal: AbortSignal,
) {
	const url = REGISTRY_API_URLS[registry](name);
	try {
		const data = await json(url, signal, { crates: registry === "cargo" });
		return {
			partial: false,
			...metadata(registry, record(data)),
		};
	} catch (error) {
		if (registry !== "npm" || !(error instanceof SourceTooLarge)) throw error;
	}
	// Abbreviated packuments retain version keys but may omit repository URLs.
	const target = toVersion.replace(/^v/, "");
	const [history, release] = await Promise.allSettled([
		json(url, signal, { accept: "application/vnd.npm.install-v1+json" }),
		json(`${url}/${encodeURIComponent(target)}`, signal),
	]);
	signal.throwIfAborted();
	const releaseData =
		release.status === "fulfilled" ? record(release.value) : {};
	const historyData =
		history.status === "fulfilled"
			? metadata("npm", record(history.value))
			: { repo: undefined, versions: [] };
	const repo = githubPath(historyData.repo)
		? historyData.repo
		: metadata("npm", releaseData).repo;
	if (historyData.versions.length)
		return { repo, versions: historyData.versions, partial: false };
	return {
		repo,
		versions: releaseData.version === target ? [target] : [],
		partial: true,
	};
}

function remember(key: string, result: Result, ttl: number) {
	if (cache.size >= 64 && !cache.has(key))
		cache.delete(cache.keys().next().value as string);
	cache.set(key, { expires: Date.now() + ttl, result });
	return result;
}

export async function getChangelog(
	raw: unknown,
	signal: AbortSignal,
): Promise<Result | null> {
	const input = changelogInput.safeParse(raw);
	if (!input.success) return null;
	const { registry, name, fromVersion, toVersion } = input.data;
	const versions = registry === "pip" ? pep440 : semver;
	const valid = (v: unknown): v is string =>
		typeof v === "string" &&
		v.length <= 128 &&
		(registry === "cargo" ? cargoRelease(v) : !!versions.valid(v));
	const compare = (a: string, b: string) => versions.compare(a, b);
	if (
		name.length > MAX_PACKAGE_NAME_LENGTH[registry] ||
		!PACKAGE_NAME_PATTERNS[registry].test(name) ||
		!valid(fromVersion) ||
		!valid(toVersion) ||
		compare(fromVersion, toVersion) >= 0
	)
		return null;
	signal.throwIfAborted();
	const key = JSON.stringify(input.data);
	const cached = cache.get(key);
	if (cached && cached.expires > Date.now()) return cached.result;
	const history =
		REGISTRY_WEB_URLS[registry](name) +
		{
			npm: "?activeTab=versions",
			pip: "#history",
			pub: "/versions",
			cargo: "/versions",
		}[registry];
	const result: Result = { entries: [], sourceUrl: history, incomplete: true };
	let failed = false;
	try {
		const meta = await registryMetadata(input.data, signal);
		signal.throwIfAborted();
		const path = githubPath(meta.repo);
		if (!path) return remember(key, result, FAILURE_TTL);
		const api = `https://api.github.com/repos/${path}`;
		const web = `https://github.com/${path}`;
		const inRange = (v: unknown): v is string =>
			valid(v) && compare(fromVersion, v) < 0 && compare(v, toVersion) <= 0;
		const expected = new Set(
			meta.versions.filter(inRange).map((v) => v.replace(/^v/, "")),
		);
		if (!expected.size) return remember(key, result, FAILURE_TTL);
		const seen = new Set<string>();
		let truncated = meta.partial;
		function add(tag: unknown, title: unknown, body: unknown, url: string) {
			if (typeof tag !== "string" || typeof body !== "string" || !body.trim())
				return;
			const v = tag.replace(/^v/, "");
			// A repository may publish several packages. Only show releases
			// actually listed by this package's registry.
			if (!expected.has(v) || seen.has(v) || result.entries.length >= 40)
				return;
			seen.add(v);
			truncated ||= body.length > 6000;
			result.entries.push({
				version: v,
				title: typeof title === "string" && title ? title.slice(0, 256) : tag,
				body: body.trim().slice(0, 6000),
				url,
			});
		}
		const covered = () =>
			seen.has(toVersion.replace(/^v/, "")) && seen.size === expected.size;
		let hasCrateTags = false;
		try {
			const releases = await json(`${api}/releases?per_page=100`, signal, {
				github: true,
			});
			if (!Array.isArray(releases))
				throw new Error("Invalid releases response");
			const notes = releases.flatMap((release) => {
				const { tag_name: tag, name: title, body, draft } = record(release);
				if (draft || typeof tag !== "string") return [];
				return [
					{
						tag,
						title,
						body,
						scoped: registry === "cargo" ? cargoTag(tag) : undefined,
					},
				];
			});
			hasCrateTags = notes.some(({ scoped }) => scoped !== undefined);
			for (const { tag, title, body, scoped } of notes) {
				if (hasCrateTags && scoped?.crate !== name) continue;
				const versionTag = scoped?.version ?? tag;
				if (valid(versionTag.replace(/^v/, "")))
					add(
						versionTag,
						typeof title === "string" && title ? title : tag,
						body,
						`${web}/releases/tag/${encodeURIComponent(tag)}`,
					);
			}
		} catch {
			signal.throwIfAborted();
			failed = true;
		}
		// A root changelog with plain version headings cannot fill in crate-specific notes.
		if (!covered() && !hasCrateTags) {
			const { text: markdown, truncated: partialMarkdown } = await read(
				`${api}/contents/CHANGELOG.md`,
				signal,
				{ github: true, markdown: true },
			);
			truncated ||= partialMarkdown;
			const url = `${web}/blob/HEAD/CHANGELOG.md`;
			const headings = [
				...markdown.matchAll(
					/^#{1,3}[ \t]+\[?(v?\d[^\s\]]{0,127}|Unreleased)\]?[^\n]*$/gim,
				),
			];
			for (const [i, h] of headings.entries()) {
				const next = headings[i + 1];
				if (partialMarkdown && !next) break;
				add(
					h[1],
					h[1],
					markdown.slice(h.index + h[0].length, next?.index),
					url,
				);
			}
		}
		result.incomplete = truncated || !covered() || !meta.versions.every(valid);
	} catch {
		signal.throwIfAborted();
		failed = true;
	}
	signal.throwIfAborted();
	result.entries.sort((a, b) => compare(b.version, a.version));
	return remember(
		key,
		result,
		!failed && result.entries.length ? SUCCESS_TTL : FAILURE_TTL,
	);
}
