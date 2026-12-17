export type HealthStatus = "online" | "offline" | "rate-limited";

function retryDelay(retryAfter: string | null): number {
	const value = retryAfter?.trim() ?? "";
	if (/^\d+$/.test(value)) return Number(value) * 1000;
	const retryAt = Date.parse(value);
	return Number.isFinite(retryAt) ? Math.max(0, retryAt - Date.now()) : 60_000;
}

export function checkHealth(onStatus: (status: HealthStatus) => void) {
	const controller = new AbortController();
	const { signal } = controller;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;

	async function probe(canRetry: boolean) {
		try {
			const response = await fetch("/api/health", { signal });
			if (signal.aborted) return;

			if (response.status !== 429) {
				onStatus(response.ok ? "online" : "offline");
				return;
			}

			onStatus("rate-limited");
			const delay = retryDelay(response.headers.get("Retry-After"));
			// Longer delays overflow the browser timer and could trigger an early retry.
			if (canRetry && delay <= 2_147_483_647) {
				retryTimer = setTimeout(() => void probe(false), delay);
			}
		} catch {
			if (!signal.aborted) onStatus("offline");
		}
	}

	void probe(true);
	return () => {
		clearTimeout(retryTimer);
		controller.abort();
	};
}
