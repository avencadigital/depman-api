import type { RegistryOutcome } from "./package-services";

interface CacheStats {
	totalEntries: number;
	validEntries: number;
	expiredEntries: number;
	errorEntries: number;
	successEntries: number;
	maxSize: number;
}

interface CacheEntry {
	data: RegistryOutcome;
	timestamp: number;
	expiresAt: number;
}

export class CacheService {
	private static instance: CacheService;
	private cache: Map<string, CacheEntry> = new Map();
	private readonly DEFAULT_TTL = 5 * 60 * 1000;
	// Shorter TTL for negative results (not-found, permanent failures): they are
	// worth remembering to spare the registry, but may be fixed upstream soon.
	private readonly ERROR_TTL = 2 * 60 * 1000;
	// Outages are remembered only briefly: long enough that a burst of analyses
	// doesn't each wait out every timeout again, short enough to recover fast.
	private readonly TRANSIENT_TTL = 30 * 1000;
	private readonly MAX_CACHE_SIZE = 500;
	private constructor() {}

	static getInstance(): CacheService {
		if (!CacheService.instance) {
			CacheService.instance = new CacheService();
		}
		return CacheService.instance;
	}

	generateKey(packageName: string, packageManager: string): string {
		// PyPI names are case-insensitive and treat runs of "-", "_" and "."
		// as equal (PEP 503). npm names are case-sensitive (legacy packages
		// like "JSONStream" and "jsonstream" are distinct) and pub names are
		// lowercase only, so those are keyed as-is.
		const normalized =
			packageManager === "pip"
				? packageName.toLowerCase().replace(/[-_.]+/g, "-")
				: packageManager === "nuget"
					? packageName.toLowerCase()
					: packageName;
		return `${packageManager}:${normalized}`;
	}

	get(packageName: string, packageManager: string): RegistryOutcome | null {
		const key = this.generateKey(packageName, packageManager);
		const entry = this.cache.get(key);
		if (!entry) return null;
		if (Date.now() > entry.expiresAt) {
			this.cache.delete(key);
			return null;
		}
		return entry.data;
	}

	set(
		packageName: string,
		packageManager: string,
		data: RegistryOutcome,
	): void {
		const key = this.generateKey(packageName, packageManager);
		const now = Date.now();
		const ttl =
			data.kind === "found"
				? this.DEFAULT_TTL
				: data.kind === "failed" && data.transient
					? this.TRANSIENT_TTL
					: this.ERROR_TTL;
		this.cache.set(key, { data, timestamp: now, expiresAt: now + ttl });
		this.enforceSizeLimit();
	}

	clear(): void {
		this.cache.clear();
	}

	getStats(): CacheStats {
		const now = Date.now();
		let validEntries = 0,
			expiredEntries = 0,
			errorEntries = 0,
			successEntries = 0;
		for (const [, entry] of this.cache) {
			if (now > entry.expiresAt) {
				expiredEntries++;
			} else {
				validEntries++;
				entry.data.kind === "found" ? successEntries++ : errorEntries++;
			}
		}
		return {
			totalEntries: this.cache.size,
			validEntries,
			expiredEntries,
			errorEntries,
			successEntries,
			maxSize: this.MAX_CACHE_SIZE,
		};
	}

	private cleanup(): void {
		const now = Date.now();
		for (const [key, entry] of this.cache) {
			if (now > entry.expiresAt) this.cache.delete(key);
		}
	}

	private enforceSizeLimit(): void {
		if (this.cache.size <= this.MAX_CACHE_SIZE) return;
		this.cleanup();
		if (this.cache.size <= this.MAX_CACHE_SIZE) return;
		const entries = Array.from(this.cache.entries()).sort(
			(a, b) => a[1].timestamp - b[1].timestamp,
		);
		const toRemove = this.cache.size - this.MAX_CACHE_SIZE;
		for (let i = 0; i < toRemove; i++) this.cache.delete(entries[i][0]);
	}
}
