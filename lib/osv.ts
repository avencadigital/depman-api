import { addAbortListener } from "node:events";
import pLimit from "p-limit";
import semver from "semver";
import * as z from "zod/v4";
import {
	MAX_ADVISORIES_PER_PACKAGE,
	MAX_CONCURRENT_REQUESTS,
	MAX_OSV_ADVISORIES_PER_ANALYSIS,
	OSV_API_URL,
	OSV_BATCH_SIZE,
	OSV_FIX_CANDIDATES,
	OSV_TIMEOUT,
} from "./constants";
import type { RegistryPackage } from "./package-services";
import type { Advisory, PackageInfo, PackageSecurity } from "./types";
import { cargoSatisfies } from "./version-utils";

const match = z.looseObject({
	vulns: z
		.array(
			z.object({
				id: z.string().regex(/^[A-Z][A-Z0-9]{1,15}-[A-Za-z0-9._:-]{1,80}$/),
			}),
		)
		.optional(),
	next_page_token: z.string().optional(),
});
const batchResponse = z.looseObject({ results: z.array(z.unknown()) });
const detail = z.object({
	id: z.string(),
	summary: z.string().optional(),
	database_specific: z.object({ severity: z.string().nullish() }).optional(),
	severity: z.array(z.object({ score: z.string() })).optional(),
	affected: z
		.array(
			z.object({
				package: z.object({ ecosystem: z.string(), name: z.string() }),
				ranges: z
					.array(
						z.object({
							type: z.string(),
							events: z.array(z.record(z.string(), z.string())),
						}),
					)
					.optional(),
			}),
		)
		.optional(),
});
type Detail = z.output<typeof detail>;
const cache = new Map<string, { expires: number; data: Detail }>();
const limitRequests = pLimit(MAX_CONCURRENT_REQUESTS);
const MAX_PENDING_REQUESTS = 4 * MAX_CONCURRENT_REQUESTS;

async function fetchJson(
	path: string,
	signal: AbortSignal,
	queries?: unknown[],
): Promise<unknown> {
	signal.throwIfAborted();
	const response = await fetch(OSV_API_URL + path, {
		signal,
		redirect: "error",
		cache: "no-store",
		...(queries && {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ queries }),
		}),
	});
	if (!response.ok || !response.body) {
		await response.body?.cancel();
		throw new Error("OSV unavailable");
	}
	// Bound decompressed response bytes even when Content-Length is absent.
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	const maxBytes = queries ? 4 * 1024 * 1024 : 256 * 1024;
	let size = 0;
	let json = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > maxBytes) {
			await reader.cancel();
			throw new Error("OSV response too large");
		}
		json += decoder.decode(value, { stream: true });
	}
	return JSON.parse(json + decoder.decode());
}

async function request(path: string, signal: AbortSignal, queries?: unknown[]) {
	signal.throwIfAborted();
	if (limitRequests.pendingCount >= MAX_PENDING_REQUESTS)
		throw new Error("OSV request queue full");
	const fetchResult = limitRequests(() => fetchJson(path, signal, queries));
	// Time spent queued counts against the caller's deadline.
	const { promise, reject } = Promise.withResolvers<never>();
	using _abortListener = addAbortListener(signal, () => reject(signal.reason));
	return await Promise.race([fetchResult, promise]);
}

type Query = { ecosystem: "npm" | "crates.io"; name: string; version: string };
type Match = { ids: string[]; incomplete: boolean };

async function batch(items: Query[], signal: AbortSignal) {
	const results = new Map<Query, Match>();
	for (let i = 0; i < items.length && !signal.aborted; i += OSV_BATCH_SIZE) {
		const group = items.slice(i, i + OSV_BATCH_SIZE);
		try {
			const body = batchResponse.parse(
				await request(
					"/querybatch",
					signal,
					group.map(({ ecosystem, name, version }) => ({
						package: { ecosystem, name },
						version,
					})),
				),
			);
			if (Object.hasOwn(body, "error") || body.results.length !== group.length)
				continue;
			group.forEach((item, index) => {
				const result = match.safeParse(body.results[index]);
				if (!result.success || Object.hasOwn(result.data, "error")) return;
				const { vulns, next_page_token: nextPage } = result.data;
				// OSV uses an empty object for a complete result with no advisories.
				if (!vulns && nextPage === undefined && Object.keys(result.data).length)
					return;
				const ids = [...new Set(vulns?.map(({ id }) => id) ?? [])];
				results.set(item, {
					ids: ids.slice(0, MAX_ADVISORIES_PER_PACKAGE),
					incomplete: !!nextPage || ids.length > MAX_ADVISORIES_PER_PACKAGE,
				});
			});
		} catch {
			// Missing results indicate failed checks, never a clean release.
		}
	}
	return results;
}

async function fetchDetail(id: string, signal: AbortSignal) {
	const cached = cache.get(id);
	if (cached && cached.expires > Date.now()) return cached.data;
	try {
		const data = detail.parse(
			await request(`/vulns/${encodeURIComponent(id)}`, signal),
		);
		if (data.id !== id || signal.aborted) return;
		if (cache.size >= 500) cache.delete(cache.keys().next().value ?? "");
		cache.set(id, { data, expires: Date.now() + 900_000 });
		return data;
	} catch {
		// The batch still confirmed this advisory ID.
		return;
	}
}

function normalizeCrateName(name: string) {
	return name.toLowerCase().replaceAll("-", "_");
}

function advisory(id: string, item: Query, data?: Detail): Advisory {
	const result: Advisory = {
		id,
		url: `https://osv.dev/vulnerability/${encodeURIComponent(id)}`,
	};
	if (!data) return result;
	result.summary = data.summary?.slice(0, 1024);
	result.severity = (
		data.database_specific?.severity || data.severity?.[0]?.score
	)?.slice(0, 256);
	const ranges = new Set<string>();
	const fixes = new Set<string>();
	for (const affected of data.affected ?? []) {
		const { ecosystem, name } = affected.package;
		if (ecosystem !== item.ecosystem) continue;
		if (
			ecosystem === "crates.io"
				? normalizeCrateName(name) !== normalizeCrateName(item.name)
				: name !== item.name
		)
			continue;
		for (const range of affected.ranges ?? []) {
			if (!["SEMVER", "ECOSYSTEM"].includes(range.type)) continue;
			let start: string | undefined;
			for (const event of range.events) {
				if (event.introduced !== undefined) {
					start =
						event.introduced === "0"
							? "*"
							: semver.valid(event.introduced)
								? `>=${event.introduced}`
								: undefined;
					continue;
				}
				const end = event.fixed ?? event.last_affected ?? event.limit;
				if (start && semver.valid(end)) {
					const interval = `${start} ${event.last_affected ? "<=" : "<"}${end}`;
					if (
						semver.satisfies(item.version, interval, {
							includePrerelease: true,
						})
					) {
						ranges.add(interval);
						if (event.fixed) fixes.add(event.fixed);
					}
				}
				start = undefined;
			}
			if (
				start &&
				semver.satisfies(item.version, start, { includePrerelease: true })
			)
				ranges.add(start);
		}
	}
	if (ranges.size) result.affectedRanges = [...ranges];
	if (fixes.size) result.fixedVersions = [...fixes].sort(semver.compare);
	return result;
}

function candidates(
	item: Query,
	security: PackageSecurity,
	range: string,
	info: Partial<RegistryPackage>,
) {
	const releases = (info.versions ?? [])
		.filter(
			(v) =>
				semver.valid(v) &&
				semver.gt(v, item.version) &&
				!semver.prerelease(v) &&
				!info.deprecatedVersions?.[v],
		)
		.sort(semver.compare);
	const known = security.advisories
		.flatMap((a) => a.affectedRanges ?? [])
		.map((r) => new semver.Range(r));
	const declared =
		item.ecosystem === "npm" ? new semver.Range(range) : undefined;
	const choices = [];
	for (const requiresManifestChange of [false, true]) {
		let count = 0;
		for (const version of releases) {
			const withinRange =
				declared?.test(version) ?? cargoSatisfies(version, range);
			if (
				withinRange === requiresManifestChange ||
				known.some((r) => r.test(version))
			)
				continue;
			choices.push({
				ecosystem: item.ecosystem,
				name: item.name,
				version,
				security,
				requiresManifestChange,
			});
			if (++count === OSV_FIX_CANDIDATES) break;
		}
	}
	return choices;
}

export async function checkLockedPackages(
	packages: PackageInfo[],
	requirements: Record<string, string>,
	registry: (name: string) => Partial<RegistryPackage> | undefined,
	parent?: AbortSignal,
	cargoRequirementFor?: (pkg: PackageInfo) => string | undefined,
) {
	const timeout = AbortSignal.timeout(OSV_TIMEOUT);
	const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
	const items = packages.flatMap((pkg) => {
		const security: PackageSecurity = { status: "unknown", advisories: [] };
		pkg.security = security;
		const { name, lockedVersion: version, packageManager } = pkg;
		if (!version) return [];
		const requirement =
			packageManager === "cargo" && cargoRequirementFor
				? cargoRequirementFor(pkg)
				: requirements[name];
		if (typeof requirement !== "string") return [];
		const info = registry(name);
		const ecosystem =
			packageManager === "npm" &&
			info &&
			semver.valid(version) &&
			semver.validRange(requirement)
				? "npm"
				: packageManager === "cargo" && cargoSatisfies(version, requirement)
					? "crates.io"
					: undefined;
		return ecosystem
			? [{ ecosystem, name, version, security, info, requirement } as const]
			: [];
	});
	const matches = await batch(items, signal);
	const ids = [
		...new Set([...matches.values()].flatMap((match) => match.ids)),
	].slice(0, MAX_OSV_ADVISORIES_PER_ANALYSIS);
	// Keep one analysis from filling the global queue with advisory details.
	const limit = pLimit(MAX_CONCURRENT_REQUESTS);
	const details = new Map(
		await Promise.all(
			ids.map((id) =>
				limit(async () => [id, await fetchDetail(id, signal)] as const),
			),
		),
	);
	const choices = items.flatMap((item) => {
		const found = matches.get(item);
		if (!found || found.incomplete) item.security.incomplete = true;
		item.security.status = found?.ids.length
			? "affected"
			: item.security.incomplete
				? "error"
				: "clear";
		if (!found?.ids.length) return [];
		item.security.advisories = found.ids.map((id) =>
			advisory(id, item, details.get(id)),
		);
		if (signal.aborted || found.ids.some((id) => !details.get(id)))
			item.security.incomplete = true;
		if (signal.aborted || found.incomplete || !item.info) return [];
		return candidates(item, item.security, item.requirement, item.info);
	});
	const verified = await batch(choices, signal);
	for (const choice of choices) {
		if (choice.security.recommendedFix) continue;
		const result = verified.get(choice);
		if (!result || result.incomplete) choice.security.incomplete = true;
		if (result && !result.incomplete && result.ids.length === 0) {
			choice.security.recommendedFix = choice.version;
			choice.security.requiresManifestChange = choice.requiresManifestChange;
		}
	}
}
