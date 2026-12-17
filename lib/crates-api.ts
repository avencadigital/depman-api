import { setTimeout } from "node:timers/promises";

let nextRequest = 0;

/** The crates.io web API permits one request per second. */
export async function waitForCratesApi(signal?: AbortSignal): Promise<void> {
	let delay = nextRequest - Date.now();
	while (delay > 0) {
		await setTimeout(delay, undefined, { signal });
		delay = nextRequest - Date.now();
	}
	signal?.throwIfAborted();
	nextRequest = Date.now() + 1_000;
}
