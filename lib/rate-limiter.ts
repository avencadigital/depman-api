import { isIP } from "node:net";
import {
	MCP_RATE_LIMIT_MAX_REQUESTS,
	RATE_LIMIT_MAX_REQUESTS,
	RATE_LIMIT_MAX_TRACKED_KEYS,
	RATE_LIMIT_WINDOW_MS,
} from "./constants";

interface RateLimitEntry {
	key: string;
	count: number;
	resetAt: number;
	next?: RateLimitEntry;
}

interface RateLimitResult {
	allowed: boolean;
	retryAfterSeconds: number;
}

function deniedUntil(resetAt: number, now: number): RateLimitResult {
	return {
		allowed: false,
		retryAfterSeconds: Math.ceil((resetAt - now) / 1000),
	};
}

// Fixed-window limiter, per key (typically a client IP bucket). In-memory and
// per-instance: on a multi-instance deployment each instance enforces its
// own window, same limitation the CacheService already has.
export class RateLimiter {
	private readonly hits = new Map<string, RateLimitEntry>();
	private oldest?: RateLimitEntry;
	private newest?: RateLimitEntry;

	constructor(
		private readonly maxRequests: number = RATE_LIMIT_MAX_REQUESTS,
		private readonly windowMs: number = RATE_LIMIT_WINDOW_MS,
	) {}

	check(key: string): RateLimitResult {
		const now = performance.now();
		this.pruneExpired(now);
		const entry = this.hits.get(key);
		if (entry) {
			if (entry.count >= this.maxRequests)
				return deniedUntil(entry.resetAt, now);
			entry.count++;
			return { allowed: true, retryAfterSeconds: 0 };
		}

		if (this.oldest && this.hits.size >= RATE_LIMIT_MAX_TRACKED_KEYS) {
			return deniedUntil(this.oldest.resetAt, now);
		}

		const admitted = { key, count: 1, resetAt: now + this.windowMs };
		this.hits.set(key, admitted);
		// Fixed windows expire in insertion order, so each entry is pruned once.
		if (this.newest) this.newest.next = admitted;
		else this.oldest = admitted;
		this.newest = admitted;
		return { allowed: true, retryAfterSeconds: 0 };
	}

	private pruneExpired(now: number): void {
		while (this.oldest && this.oldest.resetAt <= now) {
			this.hits.delete(this.oldest.key);
			this.oldest = this.oldest.next;
		}
		if (!this.oldest) this.newest = undefined;
	}
}

export const rateLimiter = new RateLimiter();

// MCP clients send several JSON-RPC requests per tool call (initialize,
// tools/list, tools/call), and ChatGPT traffic arrives from shared egress
// IPs, so /mcp gets its own, larger budget instead of sharing the REST one.
export const mcpRateLimiter = new RateLimiter(MCP_RATE_LIMIT_MAX_REQUESTS);

// Only opt in to a single address header overwritten by the trusted ingress.
export function getClientKey(headers: {
	get(name: string): string | null;
}): string {
	const header = process.env.CLIENT_IP_HEADER?.trim();
	if (!header || !/^[\w-]+$/.test(header)) return "unknown";
	const ip = headers.get(header)?.trim() ?? "";
	const version = isIP(ip);
	if (version === 4) return ip;
	if (version !== 6 || ip.includes("%")) return "unknown";

	// URL canonicalizes hex groups and converts embedded dotted IPv4 to hex.
	const address = new URL(`http://[${ip}]`).hostname.slice(1, -1);
	const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(address);
	if (mapped) {
		const high = Number.parseInt(mapped[1], 16);
		const low = Number.parseInt(mapped[2], 16);
		return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
	}

	const [start, end] = address.split("::");
	const groups = start ? start.split(":") : [];
	if (end !== undefined) {
		const suffix = end ? end.split(":") : [];
		groups.push(...Array<string>(8 - groups.length - suffix.length).fill("0"));
		groups.push(...suffix);
	}
	return `${groups.slice(0, 4).join(":")}::/64`;
}
