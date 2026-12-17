import { afterEach, describe, expect, it, vi } from "vitest";
import { RATE_LIMIT_MAX_TRACKED_KEYS } from "@/lib/constants";
import { getClientKey, RateLimiter } from "@/lib/rate-limiter";

afterEach(() => {
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

describe("getClientKey", () => {
	it("ignores forwarding headers by default", () => {
		vi.stubEnv("CLIENT_IP_HEADER", undefined);
		const headers = new Headers({
			"x-forwarded-for": "203.0.113.1, 10.0.0.1",
			"cf-connecting-ip": "198.51.100.9",
		});
		expect(getClientKey(headers)).toBe("unknown");
	});

	it("rejects invalid addresses and preserves IPv4", () => {
		vi.stubEnv("CLIENT_IP_HEADER", "x-real-ip");
		expect(getClientKey(new Headers({ "x-real-ip": "invalid" }))).toBe(
			"unknown",
		);
		expect(getClientKey(new Headers({ "x-real-ip": "fe80::1%eth0" }))).toBe(
			"unknown",
		);
		expect(getClientKey(new Headers({ "x-real-ip": "203.0.113.2" }))).toBe(
			"203.0.113.2",
		);
		expect(getClientKey(new Headers())).toBe("unknown");
	});

	it("shares one IPv6 bucket per /64 across compressed and expanded forms", () => {
		vi.stubEnv("CLIENT_IP_HEADER", "x-real-ip");
		const key = (ip: string) => getClientKey(new Headers({ "x-real-ip": ip }));
		const prefix = key("2001:DB8:0000:0001:0000:0000:0000:0001");
		expect(prefix).not.toBe("unknown");
		expect(key("2001:db8:0:1::2")).toBe(prefix);
		expect(key("2001:db8:0:2::1")).not.toBe(prefix);
		expect(key("2001:db8::1234:5678:9abc:def0")).toBe(
			key("2001:db8:0:0:1:2:3:4"),
		);
		expect(key("::")).toBe(key("::1"));
	});

	it("shares the IPv4 bucket with equivalent IPv4-mapped IPv6 addresses", () => {
		vi.stubEnv("CLIENT_IP_HEADER", "x-real-ip");
		const key = (ip: string) => getClientKey(new Headers({ "x-real-ip": ip }));
		expect(key("::ffff:203.0.113.2")).toBe(key("203.0.113.2"));
		expect(key("0:0:0:0:0:FFFF:cb00:7102")).toBe(key("203.0.113.2"));
		expect(key("::203.0.113.2")).not.toBe(key("203.0.113.2"));
	});

	it("prefers the header named by CLIENT_IP_HEADER", () => {
		vi.stubEnv("CLIENT_IP_HEADER", "CF-Connecting-IP");
		const headers = new Headers({
			"x-forwarded-for": "203.0.113.1",
			"cf-connecting-ip": "198.51.100.9",
		});
		expect(getClientKey(headers)).toBe("198.51.100.9");
	});

	it("does not trust alternatives when the configured header is missing", () => {
		vi.stubEnv("CLIENT_IP_HEADER", "cf-connecting-ip");
		expect(
			getClientKey(new Headers({ "x-forwarded-for": "203.0.113.1" })),
		).toBe("unknown");
	});
});

describe("RateLimiter", () => {
	it("allows maxRequests per window, then reports Retry-After", () => {
		vi.useFakeTimers();
		const limiter = new RateLimiter(2, 10_000);
		expect(limiter.check("a").allowed).toBe(true);
		expect(limiter.check("a").allowed).toBe(true);
		expect(limiter.check("a")).toEqual({
			allowed: false,
			retryAfterSeconds: 10,
		});
		expect(limiter.check("b").allowed).toBe(true);
		vi.advanceTimersByTime(9_999);
		expect(limiter.check("a")).toEqual({
			allowed: false,
			retryAfterSeconds: 1,
		});
		vi.advanceTimersByTime(1);
		expect(limiter.check("a").allowed).toBe(true);
	});

	it("rejects excess keys without evicting active budgets and releases slots in expiry order", () => {
		vi.useFakeTimers();
		const limiter = new RateLimiter(2, 10_000);
		expect(limiter.check("oldest").allowed).toBe(true);
		vi.advanceTimersByTime(2_500);
		for (let i = 1; i < RATE_LIMIT_MAX_TRACKED_KEYS; i++) {
			expect(limiter.check(`client-${i}`).allowed).toBe(true);
		}
		expect(limiter.check("overflow")).toEqual({
			allowed: false,
			retryAfterSeconds: 8,
		});
		expect(limiter.check("oldest").allowed).toBe(true);
		expect(limiter.check("oldest").allowed).toBe(false);
		expect(limiter.check("client-1").allowed).toBe(true);
		vi.advanceTimersByTime(7_500);
		expect(limiter.check("oldest").allowed).toBe(true);
		expect(limiter.check("overflow")).toEqual({
			allowed: false,
			retryAfterSeconds: 3,
		});
		expect(limiter.check("client-1").allowed).toBe(false);
		vi.advanceTimersByTime(2_500);
		expect(limiter.check("overflow").allowed).toBe(true);
	});
});
