import { isIP } from "node:net";
import {
	MCP_RATE_LIMIT_MAX_REQUESTS,
	RATE_LIMIT_MAX_REQUESTS,
	RATE_LIMIT_MAX_TRACKED_KEYS,
	RATE_LIMIT_WINDOW_MS,
} from "./constants";

interface RateLimitEntry {
	count: number;
	resetAt: number;
}

interface RateLimitResult {
	allowed: boolean;
	retryAfterSeconds: number;
}

// Fixed-window limiter, per key (typically client IP). In-memory and
// per-instance: on a multi-instance deployment each instance enforces its
// own window, same limitation the CacheService already has.
export class RateLimiter {
	private hits = new Map<string, RateLimitEntry>();

	constructor(
		private readonly maxRequests: number = RATE_LIMIT_MAX_REQUESTS,
		private readonly windowMs: number = RATE_LIMIT_WINDOW_MS,
	) {}

	check(key: string): RateLimitResult {
		const now = Date.now();
		const entry = this.hits.get(key);

		if (!entry || now > entry.resetAt) {
			this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
			this.enforceSizeLimit();
			return { allowed: true, retryAfterSeconds: 0 };
		}

		if (entry.count >= this.maxRequests) {
			return {
				allowed: false,
				retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
			};
		}

		entry.count++;
		return { allowed: true, retryAfterSeconds: 0 };
	}

	private enforceSizeLimit(): void {
		if (this.hits.size <= RATE_LIMIT_MAX_TRACKED_KEYS) return;
		const now = Date.now();
		for (const [key, entry] of this.hits) {
			if (now > entry.resetAt) this.hits.delete(key);
		}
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
	if (isIP(ip) === 4) return ip;
	if (isIP(ip) === 6 && !ip.includes("%"))
		return new URL(`http://[${ip}]`).hostname;
	return "unknown";
}
