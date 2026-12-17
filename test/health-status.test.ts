import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkHealth } from "@/lib/health-status";

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it.each([
	["3", 3_000],
	["Thu, 17 Dec 2026 12:00:05 GMT", 5_000],
	["invalid", 60_000],
])(
	"shows rate limiting and retries after Retry-After %s",
	async (header, delay) => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(
				new Response(null, { status: 429, headers: { "Retry-After": header } }),
			)
			.mockResolvedValueOnce(new Response());
		vi.stubGlobal("fetch", fetch);
		const onStatus = vi.fn();

		checkHealth(onStatus);
		await vi.advanceTimersByTimeAsync(delay - 1);
		expect(onStatus.mock.calls).toEqual([["rate-limited"]]);
		expect(fetch).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(1);
		expect(onStatus.mock.calls).toEqual([["rate-limited"], ["online"]]);
		expect(fetch).toHaveBeenCalledTimes(2);
	},
);

it("stops after a second rate-limited response", async () => {
	const fetch = vi
		.fn<typeof globalThis.fetch>()
		.mockResolvedValue(
			new Response(null, { status: 429, headers: { "Retry-After": "1" } }),
		);
	vi.stubGlobal("fetch", fetch);
	const onStatus = vi.fn();

	checkHealth(onStatus);
	await vi.advanceTimersByTimeAsync(120_000);

	expect(fetch).toHaveBeenCalledTimes(2);
	expect(onStatus).toHaveBeenLastCalledWith("rate-limited");
	expect(vi.getTimerCount()).toBe(0);
});

it("cancels a scheduled retry when the page unmounts", async () => {
	const fetch = vi
		.fn<typeof globalThis.fetch>()
		.mockResolvedValue(
			new Response(null, { status: 429, headers: { "Retry-After": "1" } }),
		);
	vi.stubGlobal("fetch", fetch);
	const onStatus = vi.fn();

	const stop = checkHealth(onStatus);
	await vi.advanceTimersByTimeAsync(0);
	expect(onStatus).toHaveBeenCalledWith("rate-limited");
	stop();
	await vi.runAllTimersAsync();

	expect(fetch).toHaveBeenCalledTimes(1);
});

it("aborts an in-flight probe and ignores its result after unmount", async () => {
	const response = Promise.withResolvers<Response>();
	const fetch = vi
		.fn<typeof globalThis.fetch>()
		.mockReturnValue(response.promise);
	vi.stubGlobal("fetch", fetch);
	const onStatus = vi.fn();

	const stop = checkHealth(onStatus);
	const signal = fetch.mock.calls[0]?.[1]?.signal;
	stop();
	response.resolve(new Response());
	await vi.advanceTimersByTimeAsync(0);

	expect(signal?.aborted).toBe(true);
	expect(onStatus).not.toHaveBeenCalled();
});

it("shows offline for other HTTP failures", async () => {
	const fetch = vi
		.fn<typeof globalThis.fetch>()
		.mockResolvedValue(new Response(null, { status: 503 }));
	vi.stubGlobal("fetch", fetch);
	const onStatus = vi.fn();

	checkHealth(onStatus);
	await vi.runAllTimersAsync();

	expect(onStatus.mock.calls).toEqual([["offline"]]);
	expect(fetch).toHaveBeenCalledTimes(1);
});
