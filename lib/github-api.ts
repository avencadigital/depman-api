const WINDOW = 60 * 60_000;
const REQUEST_LIMIT = 60;
const CHANGELOG_RESERVE = 10;
const requests: number[] = [];

export function reserveGitHubRequest(source: "actions" | "changelog") {
	const now = Date.now();
	while (requests.length && requests[0] <= now - WINDOW) requests.shift();
	const limit =
		source === "actions" ? REQUEST_LIMIT - CHANGELOG_RESERVE : REQUEST_LIMIT;
	if (requests.length >= limit)
		throw new Error("GitHub request budget exhausted");
	requests.push(now);
}
