import pLimit from "p-limit";
import * as semver from "semver";
import { CacheService } from "./cache-service";
import {
	BATCH_TIMEOUT,
	CRATES_USER_AGENT,
	DEFAULT_TIMEOUT,
	MAX_CONCURRENT_REQUESTS,
	REGISTRY_API_URLS,
} from "./constants";
import { waitForCratesApi } from "./crates-api";
import { lookupDockerHub } from "./docker-registry";
import {
	fetchGitHubActionTags,
	GitHubActionNotFoundError,
	GitHubActionRegistryError,
	selectGitHubActionTag,
} from "./github-actions-registry";
import { goVersionMatchesPath } from "./go-modules";
import { nugetReleaseVersions } from "./nuget";
import {
	isRetryableError,
	type RetryOptions,
	RetryPresets,
	retryWithBackoff,
} from "./retry-util";
import type { PackageManager, PackageMetadata } from "./types";
import { cargoRelease } from "./version-utils";

// ---------------------------------------------------------------------------
// Registry lookup module. Callers get a typed outcome and never see HTTP,
// retries or cache details. Cache policy per outcome kind lives in CacheService.
// ---------------------------------------------------------------------------

export interface RegistryPackage {
	latestVersion: string;
	latestIncludingPrerelease?: string;
	description?: string;
	homepage?: string;
	metadata?: PackageMetadata;
	// Internal: eligible releases (newest first, capped) and any npm notices.
	versions?: string[];
	deprecatedVersions?: Record<string, string | true>;
	yankedVersions?: string[];
}

export type RegistryOutcome =
	| { kind: "found"; info: RegistryPackage }
	| { kind: "not-found" }
	// `transient` = retrying later may succeed (timeout, abort, network, 5xx).
	| { kind: "failed"; message: string; transient: boolean };

export interface LookupOptions {
	// Deadline for the whole call; an aborted lookup fails as transient.
	signal?: AbortSignal;
	currentVersion?: string;
}

const cache = CacheService.getInstance();
// Intentionally process-wide, not per request: it caps the total number of
// in-flight registry calls across single and batch lookups, protecting the
// upstream registries (and our IP's standing with them) from bursts. The
// batch workers submit one lookup at a time to leave room for later callers.
const concurrencyLimit = pLimit(MAX_CONCURRENT_REQUESTS);
// Queue NuGet flights before they can take a shared registry slot.
const nugetConcurrencyLimit = pLimit(4);
interface Flight {
	controller: AbortController;
	result: Promise<RegistryOutcome>;
	waiters: number;
}
const inFlight = new Map<string, Flight>();

function extractRepoUrl(repo: unknown): string | undefined {
	if (!repo) return undefined;
	if (typeof repo === "string") return cleanRepoUrl(repo);
	if (typeof repo === "object" && repo !== null) {
		const repoObj = repo as { url?: string };
		if (repoObj.url) return cleanRepoUrl(repoObj.url);
	}
	return undefined;
}

function cleanRepoUrl(url: string): string {
	return url
		.replace(/^git\+/, "")
		.replace(/^git:\/\//, "https://")
		.replace(/\.git$/, "")
		.replace(/^ssh:\/\/git@github\.com/, "https://github.com");
}

async function fetchAndValidate(
	url: string,
	timeout: number = DEFAULT_TIMEOUT,
	signal?: AbortSignal,
	boundedRegistry?: "cargo" | "cargo-index" | "go" | "nuget",
): Promise<{ data: unknown } | null> {
	if (boundedRegistry === "cargo") await waitForCratesApi(signal);
	const controller = new AbortController();
	const timeoutId = setTimeout(() => controller.abort(), timeout);
	try {
		const response = await fetch(url, {
			headers: {
				Accept: boundedRegistry === "go" ? "text/plain" : "application/json",
				...((boundedRegistry === "cargo" ||
					boundedRegistry === "cargo-index") && {
					"User-Agent": CRATES_USER_AGENT,
				}),
			},
			...(boundedRegistry && { redirect: "error" }),
			signal: signal
				? AbortSignal.any([controller.signal, signal])
				: controller.signal,
		});
		if (!response.ok) {
			await response.body?.cancel();
			if (
				response.status === 404 ||
				(boundedRegistry === "go" && response.status === 410)
			)
				return null;
			throw new HttpStatusError(response.status);
		}
		// Fetch resolves at headers. Keep the deadline active through the body.
		let data: unknown;
		if (boundedRegistry) {
			const body = await readRegistryText(
				response,
				boundedRegistry === "go" || boundedRegistry === "nuget"
					? 1024 * 1024
					: 8 * 1024 * 1024,
			);
			data =
				boundedRegistry === "go"
					? body
					: boundedRegistry === "cargo-index"
						? body
								.trim()
								.split("\n")
								.map((line): unknown => JSON.parse(line))
						: JSON.parse(body);
		} else {
			data = await response.json();
		}
		controller.signal.throwIfAborted();
		return { data };
	} finally {
		clearTimeout(timeoutId);
	}
}

async function readRegistryText(
	response: Response,
	maxBytes: number,
): Promise<string> {
	if (!response.body) return "";
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let size = 0;
	let body = "";
	while (true) {
		const { done, value } = await reader.read();
		if (done) return body + decoder.decode();
		size += value.byteLength;
		if (size > maxBytes) {
			await reader.cancel();
			throw new Error("Registry response too large");
		}
		body += decoder.decode(value, { stream: true });
	}
}

class HttpStatusError extends Error {
	status: number;
	constructor(status: number) {
		super(`HTTP error! status: ${status}`);
		this.name = "HttpStatusError";
		this.status = status;
	}
}

// ---------------------------------------------------------------------------
// Generic registry fetcher – eliminates duplicated cache/fetch/error logic
// ---------------------------------------------------------------------------

type RegistryName = PackageManager;

// Registry fields as read from a response; `metadata` is shaped from these.
type MappedPackage = Omit<RegistryPackage, "metadata"> & PackageMetadata;

interface RegistryConfig {
	cacheKey: RegistryName | "cargo-index";
	buildUrl: (packageName: string) => string;
	mapResponse: (data: unknown, name: string) => MappedPackage | null;
}

interface FetchOptions extends LookupOptions {
	timeout?: number;
	retry?: RetryOptions;
}

function buildPackageMetadata(
	info: PackageMetadata,
): PackageMetadata | undefined {
	const metadata: PackageMetadata = {};
	if (info.license) metadata.license = info.license;
	if (info.repository) metadata.repository = info.repository;
	if (info.deprecated) {
		metadata.deprecated = info.deprecated;
		if (info.deprecationScope)
			metadata.deprecationScope = info.deprecationScope;
		if (info.replacedBy) metadata.replacedBy = info.replacedBy;
	}
	if (info.lastPublished) metadata.lastPublished = info.lastPublished;
	if (info.keywords?.length) metadata.keywords = info.keywords;
	return Object.keys(metadata).length > 0 ? metadata : undefined;
}

function toFailure(error: unknown, signal?: AbortSignal): RegistryOutcome {
	// Check the caller's signal first: its abort must not be mistaken for our
	// own per-request timeout (both surface as an abort error from fetch).
	if (signal?.aborted) {
		return { kind: "failed", message: "Request aborted", transient: true };
	}
	if (!(error instanceof Error)) {
		return { kind: "failed", message: "Unknown error", transient: false };
	}
	return {
		kind: "failed",
		message: error.name === "AbortError" ? "Request timeout" : error.message,
		transient:
			isRetryableError(error) ||
			(error instanceof HttpStatusError &&
				error.status >= 500 &&
				error.status < 600),
	};
}

async function fetchFromRegistry(
	packageName: string,
	config: RegistryConfig,
	options: FetchOptions = {},
): Promise<RegistryOutcome> {
	const { signal } = options;
	if (signal?.aborted) return toFailure(signal.reason, signal);
	const cached = cache.get(packageName, config.cacheKey);
	if (cached) return cached;

	const key = cache.generateKey(packageName, config.cacheKey);
	let flight = inFlight.get(key);
	if (!flight) {
		// The first caller selects the attempt budget. Only the last waiter
		// leaving can cancel the shared request, including while it is queued.
		const controller = new AbortController();
		const schedule = () =>
			concurrencyLimit(() =>
				queryRegistry(packageName, config, {
					...options,
					signal: controller.signal,
				}),
			);
		const scheduled =
			config.cacheKey === "nuget"
				? nugetConcurrencyLimit(() =>
						controller.signal.aborted
							? toFailure(controller.signal.reason, controller.signal)
							: schedule(),
					)
				: schedule();
		const result = scheduled.finally(() => {
			if (inFlight.get(key)?.controller === controller) inFlight.delete(key);
		});
		flight = { controller, result, waiters: 0 };
		inFlight.set(key, flight);
	}
	flight.waiters++;
	const cancelled = Promise.withResolvers<RegistryOutcome>();
	const onAbort = () => cancelled.resolve(toFailure(signal?.reason, signal));
	signal?.addEventListener("abort", onAbort, { once: true });
	try {
		return await Promise.race([flight.result, cancelled.promise]);
	} finally {
		signal?.removeEventListener("abort", onAbort);
		if (--flight.waiters === 0 && inFlight.get(key) === flight) {
			inFlight.delete(key);
			flight.controller.abort();
		}
	}
}

async function queryRegistry(
	packageName: string,
	config: RegistryConfig,
	options: FetchOptions,
): Promise<RegistryOutcome> {
	try {
		const response = await retryWithBackoff(
			() =>
				fetchAndValidate(
					config.buildUrl(packageName),
					options.timeout,
					options.signal,
					config.cacheKey === "cargo" ||
						config.cacheKey === "cargo-index" ||
						config.cacheKey === "go" ||
						config.cacheKey === "nuget"
						? config.cacheKey
						: undefined,
				),
			{ ...RetryPresets.standard, ...options.retry, signal: options.signal },
		);

		options.signal?.throwIfAborted();
		let outcome: RegistryOutcome = { kind: "not-found" };
		const mapped = response
			? config.mapResponse(response.data, packageName)
			: null;
		if (mapped) {
			const {
				latestVersion,
				latestIncludingPrerelease,
				description,
				homepage,
				versions,
				deprecatedVersions,
				yankedVersions,
				...rest
			} = mapped;
			outcome = {
				kind: "found",
				info: {
					latestVersion,
					...(latestIncludingPrerelease && { latestIncludingPrerelease }),
					description,
					homepage,
					metadata: buildPackageMetadata(rest),
				},
			};
			if (versions) outcome.info.versions = versions;
			if (deprecatedVersions)
				outcome.info.deprecatedVersions = deprecatedVersions;
			if (yankedVersions?.length) outcome.info.yankedVersions = yankedVersions;
		}
		cache.set(packageName, config.cacheKey, outcome);
		return outcome;
	} catch (error) {
		const outcome = toFailure(error, options.signal);
		// A caller abort says nothing about the registry: never cache it.
		if (!options.signal?.aborted)
			cache.set(packageName, config.cacheKey, outcome);
		return outcome;
	}
}

// ---------------------------------------------------------------------------
// Type-safe accessors for unknown registry response data
// ---------------------------------------------------------------------------

function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function asStringArray(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	return value.every((v) => typeof v === "string")
		? (value as string[])
		: undefined;
}

// PyPI reports `keywords` as a single comma-separated string, not an array.
function asKeywordList(value: unknown): string[] | undefined {
	if (Array.isArray(value)) return asStringArray(value);
	if (typeof value !== "string") return undefined;
	const keywords = value
		.split(",")
		.map((keyword) => keyword.trim())
		.filter(Boolean);
	return keywords.length > 0 ? keywords : undefined;
}

// ---------------------------------------------------------------------------
// Registry-specific configurations (URL + response mapper only)
// ---------------------------------------------------------------------------

const npmConfig: RegistryConfig = {
	cacheKey: "npm",
	buildUrl: REGISTRY_API_URLS.npm,
	mapResponse: (raw) => {
		const data = asRecord(raw) ?? {};
		const distTags = asRecord(data["dist-tags"]);
		const latestVersion = asString(distTags?.latest) ?? "unknown";
		const versions = asRecord(data.versions);
		const latestVersionData = asRecord(versions?.[latestVersion]) ?? {};
		const timeData = asRecord(data.time) ?? {};

		const rawLatest = latestVersionData.deprecated;
		const latestDeprecated =
			typeof rawLatest === "string" || typeof rawLatest === "boolean"
				? rawLatest
				: undefined;
		const deprecated = latestDeprecated ?? data.deprecated;

		return {
			latestVersion,
			description: asString(data.description),
			homepage: asString(data.homepage) || extractRepoUrl(data.repository),
			license:
				typeof data.license === "string"
					? data.license
					: asString(asRecord(data.license)?.type),
			repository: extractRepoUrl(data.repository),
			deprecated:
				typeof deprecated === "string" || typeof deprecated === "boolean"
					? deprecated
					: undefined,
			deprecationScope: latestDeprecated !== undefined ? "latest" : "package",
			lastPublished:
				asString(timeData[latestVersion]) || asString(timeData.modified),
			keywords: asStringArray(data.keywords)?.slice(0, 10),
			...npmReleases(versions),
		};
	},
};

// Caps what one cached npm or Cargo entry keeps. Newest releases are kept, so the
// highest version a range allows is still found unless all of them are older.
const MAX_CACHED_VERSIONS = 2000;
const MAX_NOTICE_LENGTH = 500;

function npmReleases(versions: Record<string, unknown> | undefined): {
	versions?: string[];
	deprecatedVersions?: Record<string, string | true>;
} {
	if (!versions) return {};
	const kept = Object.keys(versions)
		.filter((version) => semver.valid(version) === version)
		.sort(semver.rcompare)
		.slice(0, MAX_CACHED_VERSIONS);
	const deprecatedVersions: Record<string, string | true> = {};
	for (const version of kept) {
		const notice = asRecord(versions[version])?.deprecated;
		if (notice === true) deprecatedVersions[version] = true;
		// An empty string is how npm withdraws a notice.
		else if (typeof notice === "string" && notice)
			deprecatedVersions[version] = notice.slice(0, MAX_NOTICE_LENGTH);
	}
	return { versions: kept, deprecatedVersions };
}

const pypiConfig: RegistryConfig = {
	cacheKey: "pip",
	buildUrl: REGISTRY_API_URLS.pip,
	mapResponse: (raw) => {
		const data = asRecord(raw) ?? {};
		const info = asRecord(data.info) ?? {};
		const releases = asRecord(data.releases) ?? {};
		const version = asString(info.version);
		const releaseList = version ? releases[version] : undefined;
		const latestRelease =
			Array.isArray(releaseList) && releaseList.length > 0
				? asRecord(releaseList.at(-1))
				: undefined;
		const projectUrls = asRecord(info.project_urls);

		return {
			latestVersion: version ?? "unknown",
			description: asString(info.summary),
			homepage:
				asString(info.home_page) ||
				asString(projectUrls?.Homepage) ||
				asString(projectUrls?.homepage),
			license: asString(info.license),
			repository:
				asString(projectUrls?.Repository) ||
				asString(projectUrls?.Source) ||
				asString(projectUrls?.GitHub),
			lastPublished:
				asString(latestRelease?.upload_time_iso_8601) ||
				asString(latestRelease?.upload_time),
			keywords: asKeywordList(info.keywords)?.slice(0, 10),
		};
	},
};

const pubConfig: RegistryConfig = {
	cacheKey: "pub",
	buildUrl: REGISTRY_API_URLS.pub,
	mapResponse: (raw) => {
		const data = asRecord(raw) ?? {};
		const latest = asRecord(data.latest) ?? {};
		const pubspec = asRecord(latest.pubspec) ?? {};

		return {
			latestVersion: asString(latest.version) ?? "unknown",
			description: asString(pubspec.description),
			homepage: asString(pubspec.homepage) || asString(pubspec.repository),
			repository:
				asString(pubspec.repository) || asString(pubspec.issue_tracker),
			// pub.dev marks a whole package discontinued, without a message.
			deprecated: data.isDiscontinued === true || undefined,
			deprecationScope: "package",
			replacedBy: asString(data.replacedBy),
			lastPublished: asString(latest.published),
			keywords: asStringArray(pubspec.topics)?.slice(0, 10),
		};
	},
};

function crateVersions(releases: Map<string, Record<string, unknown>>) {
	const sorted = [...releases.keys()].sort(semver.rcompare);
	const eligible = sorted.filter(
		(version) => releases.get(version)?.yanked === false,
	);
	return {
		latestVersion:
			eligible.find((version) => !semver.prerelease(version)) ?? "unknown",
		versions: eligible.slice(0, MAX_CACHED_VERSIONS),
		yankedVersions: sorted
			.filter((version) => releases.get(version)?.yanked === true)
			.slice(0, MAX_CACHED_VERSIONS),
	};
}

function crateReleases(entries: unknown[], key: "num" | "vers") {
	const releases = new Map<string, Record<string, unknown>>();
	for (const value of entries) {
		const release = asRecord(value);
		const version = asString(release?.[key]);
		if (
			typeof release?.yanked === "boolean" &&
			version &&
			cargoRelease(version)
		) {
			releases.set(version, release);
		}
	}
	return releases;
}

const cargoIndex: RegistryConfig = {
	cacheKey: "cargo-index",
	buildUrl: (name) => {
		const slug = name.toLowerCase();
		const prefix =
			slug.length <= 2
				? String(slug.length)
				: slug.length === 3
					? `3/${slug[0]}`
					: `${slug.slice(0, 2)}/${slug.slice(2, 4)}`;
		return `https://index.crates.io/${prefix}/${slug}`;
	},
	mapResponse: (raw, name) => {
		if (!Array.isArray(raw))
			throw new Error("Invalid crates.io index response");
		const matching = raw.filter((entry) => asRecord(entry)?.name === name);
		if (!matching.length) throw new Error("Crate name does not match index");
		return crateVersions(crateReleases(matching, "vers"));
	},
};

const registryConfigs: Record<
	Exclude<RegistryName, "docker" | "github-actions">,
	RegistryConfig
> = {
	nuget: {
		cacheKey: "nuget",
		buildUrl: REGISTRY_API_URLS.nuget,
		mapResponse: (raw) => {
			const data = asStringArray(asRecord(raw)?.data);
			if (!data) throw new Error("Invalid NuGet registry response");
			if (!data.length) return null;
			const releases = nugetReleaseVersions(data);
			if (!releases) throw new Error("Invalid NuGet release versions");
			return releases;
		},
	},
	go: {
		cacheKey: "go",
		buildUrl: REGISTRY_API_URLS.go,
		mapResponse: (raw, name) => {
			if (typeof raw !== "string") throw new Error("Invalid Go proxy response");
			const versions = [...new Set(raw.split(/\r?\n/))]
				.filter(
					(version) =>
						goVersionMatchesPath(name, version) && !semver.prerelease(version),
				)
				.sort(semver.rcompare)
				.slice(0, MAX_CACHED_VERSIONS);
			return { latestVersion: versions[0] ?? "unknown", versions };
		},
	},
	cargo: {
		cacheKey: "cargo",
		buildUrl: REGISTRY_API_URLS.cargo,
		mapResponse: (raw) => {
			const data = asRecord(raw);
			const crate = asRecord(data?.crate);
			if (!crate || !Array.isArray(data?.versions))
				throw new Error("Invalid crates.io response");
			const releases = crateReleases(data.versions, "num");
			const versions = crateVersions(releases);
			const latest = releases.get(versions.latestVersion);
			return {
				...versions,
				description: asString(crate.description),
				homepage: asString(crate.homepage) || asString(crate.repository),
				repository: asString(crate.repository),
				license: asString(latest?.license),
				lastPublished:
					asString(latest?.updated_at) || asString(latest?.created_at),
				keywords: asStringArray(crate.keywords)?.slice(0, 10),
			};
		},
	},
	composer: {
		cacheKey: "composer",
		buildUrl: REGISTRY_API_URLS.composer,
		mapResponse: (raw, name) => {
			const entries = asRecord(asRecord(raw)?.packages)?.[name];
			const versions = Array.isArray(entries) ? entries : [];
			let latestVersion = "unknown";
			for (const entry of versions) {
				const version = semver.valid(asString(asRecord(entry)?.version));
				if (!version || semver.prerelease(version)) continue;
				if (latestVersion === "unknown" || semver.gt(version, latestVersion))
					latestVersion = version;
			}
			// Packagist p2 deltas omit unchanged metadata after the first record.
			const first = asRecord(versions[0]);
			return {
				latestVersion,
				description: asString(first?.description),
				homepage: asString(first?.homepage),
				repository: asString(asRecord(first?.source)?.url),
			};
		},
	},
	npm: npmConfig,
	pip: pypiConfig,
	pub: pubConfig,
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

async function lookupGitHubAction(
	name: string,
	options?: LookupOptions,
): Promise<RegistryOutcome> {
	try {
		const tags = await fetchGitHubActionTags(name, options?.signal);
		return {
			kind: "found",
			info: {
				latestVersion:
					selectGitHubActionTag(tags, options?.currentVersion) ?? "unknown",
			},
		};
	} catch (error) {
		if (error instanceof GitHubActionNotFoundError)
			return { kind: "not-found" };
		return {
			kind: "failed",
			message: "GitHub Actions registry lookup failed",
			transient:
				!!options?.signal?.aborted ||
				error instanceof GitHubActionRegistryError,
		};
	}
}

export function getPackage(
	packageName: string,
	packageManager: RegistryName,
	options?: LookupOptions,
): Promise<RegistryOutcome> {
	if (packageManager === "docker") {
		return lookupDockerHub(
			packageName,
			options?.currentVersion,
			options?.signal,
		);
	}
	if (packageManager === "github-actions")
		return lookupGitHubAction(packageName, options);
	return fetchFromRegistry(
		packageName,
		registryConfigs[packageManager],
		options,
	);
}

/** Batch lookup, tuned for many packages. Outcomes keep the input order. */
export async function getPackages(
	packages: Array<{
		name: string;
		manager: RegistryName;
		currentVersion?: string;
	}>,
	options?: LookupOptions,
): Promise<RegistryOutcome[]> {
	const batchOptions: FetchOptions = {
		...options,
		timeout: BATCH_TIMEOUT,
		retry: RetryPresets.batch,
	};
	const results = new Array<RegistryOutcome>(packages.length);
	let next = 0;
	async function worker() {
		while (next < packages.length) {
			const i = next++;
			const pkg = packages[i];
			results[i] =
				pkg.manager === "cargo"
					? await fetchFromRegistry(pkg.name, cargoIndex, batchOptions)
					: await getPackage(pkg.name, pkg.manager, {
							...batchOptions,
							currentVersion: pkg.currentVersion,
						});
		}
	}
	await Promise.all(
		Array.from(
			{ length: Math.min(packages.length, MAX_CONCURRENT_REQUESTS) },
			worker,
		),
	);
	return results;
}
