import { vi } from "vitest";
import { app } from "@/lib/app";
import { CacheService } from "@/lib/cache-service";
import {
	failingPackages,
	npmResponses,
	pubResponses,
	pypiResponses,
} from "./fixtures/registry";

const REGISTRY_ROUTES: Array<{
	prefix: string;
	suffix: string;
	responses: Record<string, unknown>;
}> = [
	{
		prefix: "https://repo.packagist.org/p2/",
		suffix: ".json",
		responses: {
			"vendor/logger": {
				packages: {
					"vendor/logger": [
						{ version: "3.0.0-beta.1", description: "Logger" },
						{ version: "v2.4.1" },
						{ version: "2.1.0" },
					],
				},
			},
			"vendor/test": { packages: { "vendor/test": [{ version: "1.9.0" }] } },
		},
	},
	{
		prefix: "https://registry.npmjs.org/",
		suffix: "",
		responses: npmResponses,
	},
	{
		prefix: "https://pypi.org/pypi/",
		suffix: "/json",
		responses: pypiResponses,
	},
	{
		prefix: "https://pub.dev/api/packages/",
		suffix: "",
		responses: pubResponses,
	},
];

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

export const registryFetch = vi.fn(async (input: string | URL | Request) => {
	const url =
		typeof input === "string"
			? input
			: input instanceof URL
				? input.href
				: input.url;
	if (url === "https://index.crates.io/se/rd/serde") {
		return new Response(
			["1.0.0", "1.1.0", "1.2.0"]
				.map((vers) =>
					JSON.stringify({ name: "serde", vers, yanked: vers === "1.2.0" }),
				)
				.join("\n"),
		);
	}
	if (url === "https://crates.io/api/v1/crates/serde") {
		return jsonResponse({
			crate: { description: "Serialization" },
			versions: [{ num: "1.1.0", yanked: false }],
		});
	}
	if (url === "https://proxy.golang.org/golang.org/x/text/@v/list") {
		return new Response("v0.1.0\nv0.3.0\nv0.4.0-rc.1\n");
	}
	if (url.startsWith("https://azuresearch-usnc.nuget.org/autocomplete?")) {
		const id = new URL(url).searchParams.get("id");
		return jsonResponse({
			data:
				id === "demo.package" || id === "_demo.package_"
					? ["2.0.0-alpha.10", "2.0.0-alpha.2", "1.2.0.4", "1.2.0", "1.0.0"]
					: [],
		});
	}
	if (
		url ===
		"https://api.github.com/repos/example/test-action/tags?per_page=100&page=1"
	) {
		return jsonResponse(
			["v1", "v2", "v1.0.0", "v2.0.0"].map((name) => ({ name })),
		);
	}
	if (
		url ===
		"https://api.github.com/repos/example/major-only/tags?per_page=100&page=1"
	) {
		return jsonResponse(["v3", "v1", "v2"].map((name) => ({ name })));
	}
	if (
		url ===
		"https://api.github.com/repos/example/minor-only/tags?per_page=100&page=1"
	) {
		return jsonResponse(["v2.9", "v2.10"].map((name) => ({ name })));
	}
	if (url.startsWith("https://api.github.com/repos/example/paginated/tags?")) {
		const nextPage = Number(new URL(url).searchParams.get("page")) + 1;
		return Response.json([{ name: "v1" }], {
			headers: {
				link: `<https://api.github.com/repos/example/paginated/tags?page=${nextPage}>; rel="next"`,
			},
		});
	}
	if (
		url ===
		"https://hub.docker.com/v2/namespaces/library/repositories/alpine/tags?page_size=100&page=1"
	) {
		return jsonResponse({
			next: null,
			results: ["3.20", "3.21", "3.22.0", "3.23-alpine", "latest"].map(
				(name) => ({ name }),
			),
		});
	}
	for (const route of REGISTRY_ROUTES) {
		if (!url.startsWith(route.prefix)) continue;
		const encoded = url.slice(
			route.prefix.length,
			url.length - route.suffix.length,
		);
		const name = encoded.split("/").map(decodeURIComponent).join("/");
		const failure = failingPackages[name];
		if (failure) return jsonResponse({ error: "upstream failure" }, failure);
		const body = route.responses[name];
		return body
			? jsonResponse(body)
			: jsonResponse({ error: "Not found" }, 404);
	}
	throw new Error(`Unexpected fetch in test: ${url}`);
});

export function resetState(): void {
	CacheService.getInstance().clear();
	registryFetch.mockClear();
}

// Each call gets its own client IP so the per-IP rate limiter (30 req/min)
// never interferes, unless a test passes an explicit IP.
let ipCounter = 0;
export function nextIp(): string {
	ipCounter++;
	return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
}

export function request(
	path: string,
	init: RequestInit & { ip?: string } = {},
): Promise<Response> {
	const { ip, ...rest } = init;
	const headers = new Headers(rest.headers);
	if (!headers.has("host")) headers.set("host", "localhost");
	if (!headers.has("x-forwarded-for")) {
		headers.set("x-forwarded-for", ip ?? nextIp());
	}
	return Promise.resolve(
		app.request(`http://localhost${path}`, { ...rest, headers }),
	);
}

export function postAnalyze(
	body: string,
	contentType: string | null = "application/json",
): Promise<Response> {
	const headers: Record<string, string> = {};
	if (contentType !== null) headers["Content-Type"] = contentType;
	return request("/api/analyze-packages", { method: "POST", body, headers });
}

export function registryUrlsFetched(): string[] {
	return registryFetch.mock.calls.map(([input]) => String(input));
}
