import {
	createMcpHandler,
	hostHeaderValidationResponse,
	originValidationResponse,
} from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { analyzeManifest, lookupPackage } from "@/lib/analysis-service";
import { CacheService } from "@/lib/cache-service";
import { getChangelog } from "@/lib/changelog";
import {
	ALLOWED_FILE_TYPES,
	MAX_CONTENT_SIZE,
	MAX_FILENAME_LENGTH,
} from "@/lib/constants";
import { createDepmanMcpServer } from "@/lib/mcp/server";
import { getClientKey, mcpRateLimiter, rateLimiter } from "@/lib/rate-limiter";
import { type LockfileInput, lockfileSchema } from "@/lib/types";
import packageJson from "@/package.json";

export const app = new Hono().basePath("/api");

const MCP_PATH = "/api/mcp";

// Validate MCP before preflight and handler dispatch. Keep REST CORS intact.
const mcpOrigins = (
	process.env.MCP_ALLOWED_ORIGINS ??
	(process.env.NODE_ENV === "production"
		? "https://api.depman.cloud"
		: "http://localhost,http://localhost:3000,http://127.0.0.1:3000,http://[::1]:3000")
)
	.split(",")
	.map((value) => new URL(value.trim()));
const mcpHosts = mcpOrigins.map((url) => url.hostname);
const restCors = cors();
const mcpCors = cors({ origin: mcpOrigins.map((url) => url.origin) });
app.use("*", async (c, next) => {
	if (c.req.path !== MCP_PATH) return restCors(c, next);
	const req = c.req.raw;
	const invalid =
		hostHeaderValidationResponse(req, mcpHosts) ??
		originValidationResponse(req, mcpHosts);
	if (invalid) return invalid;
	const origin = req.headers.get("origin");
	if (origin !== null && !mcpOrigins.some((url) => url.origin === origin)) {
		return c.json({ error: "Origin not allowed" }, 403);
	}
	return mcpCors(c, next);
});

// Rate limiting middleware (per client IP; /mcp has its own budget)
app.use("*", async (c, next) => {
	const key = getClientKey(c.req.raw.headers);
	const limiter = c.req.path === MCP_PATH ? mcpRateLimiter : rateLimiter;
	const { allowed, retryAfterSeconds } = limiter.check(key);
	if (!allowed) {
		c.header("Retry-After", String(retryAfterSeconds));
		return c.json({ error: "Too many requests, please try again later" }, 429);
	}
	return next();
});

// --- Health ---
const cache = CacheService.getInstance();
app.get("/health", (c) =>
	c.json({
		message: "Good!",
		status: "ok",
		version: packageJson.version,
		uptime: process.uptime(),
		cache: cache.getStats(),
	}),
);

// --- API Info (GET /api/analyze-packages) ---
app.get("/analyze-packages", (c) => {
	return c.json({
		name: "Dep-Man — Dependency Manager API",
		version: packageJson.version,
		status: "operational",
		description:
			"Analyze package dependencies and check for outdated packages across multiple package managers.",
		documentation: "https://docs.depman.cloud/",
		endpoints: {
			"POST /api/analyze-packages": {
				description: "Analyze package file content for outdated dependencies",
				contentType: "application/json",
				body: {
					content: "string (required) - Package file content",
					checkVulnerabilities:
						"Optional boolean - query OSV for locked npm or Cargo versions (default false)",
					fileName:
						"string (optional) - Original filename to help detect package manager",
					lockfile:
						"Optional package-lock.json, pnpm-lock.yaml, yarn.lock or Cargo.lock with fileName, content and optional pnpm importer",
				},
				supportedFormats: [
					"package.json (npm/yarn/pnpm)",
					"requirements.txt (pip)",
					"pubspec.yaml (Dart/Flutter)",
					"composer.json (PHP)",
					"Cargo.toml (Rust)",
					"go.mod (Go Modules)",
					"Dockerfile (Docker Hub)",
					"compose.yaml (Docker Compose)",
					".csproj (NuGet PackageReference)",
					".github/workflows/*.yml and *.yaml (GitHub Actions)",
				],
			},
			"GET /api/package/:registry/:name": {
				description: "Get information for a single package",
				parameters: {
					registry:
						"npm | pip | pypi | pub | dart | flutter | composer | packagist | cargo | crates.io | go | golang | docker | dockerhub | nuget | github-actions",
					name: "Package name",
				},
				queryParams: {
					current: "string (optional) - Current version to compare",
				},
			},
			"POST /api/mcp": {
				description:
					"Model Context Protocol server (Streamable HTTP) for AI agents",
				tools: [
					"analyze_dependencies",
					"get_package_info",
					"get_package_changelog",
				],
			},
			"POST /api/package-changelog": {
				description: "Release notes after fromVersion through toVersion",
			},
		},
		links: {
			api: "https://api.depman.cloud",
			website: "https://depman.cloud",
			github: "https://github.com/avencadigital/depman-vscode-extension",
		},
	});
});

// --- Errors ---

// Unexpected errors (including a body that is not valid JSON) become a
// generic 500; the message is only exposed in development. Server-side
// failures are always logged so they show up in the container logs; a
// malformed JSON body is the client's mistake and is not.
app.onError((error, c) => {
	if (error instanceof HTTPException) return error.getResponse();
	if (!(error instanceof SyntaxError))
		console.error(`Error in ${c.req.method} ${c.req.path}:`, error);
	const message =
		process.env.NODE_ENV === "development"
			? error.message
			: "Internal server error";
	return c.json({ error: message }, 500);
});

// --- Analyze Packages (POST) ---

// Enforces the size limit while streaming, so a chunked body without a
// Content-Length header can't make the server buffer an unbounded payload.
const analyzeBodyLimit = bodyLimit({
	maxSize: MAX_CONTENT_SIZE,
	onError: (c) => c.json({ error: "Payload too large (max 5MB)" }, 413),
});

// Only the shape is checked here: malformed lockfile content is not an error,
// it just leaves the resolution unknown.
function isLockfileInput(value: unknown): value is LockfileInput {
	return lockfileSchema.safeParse(value).success;
}

app.post("/package-changelog", analyzeBodyLimit, async (c) => {
	const result = await getChangelog(
		await c.req.json().catch(() => null),
		c.req.raw.signal,
	);
	return result
		? c.json(result)
		: c.json({ error: "Invalid package or version interval" }, 400);
});

app.post("/analyze-packages", analyzeBodyLimit, async (c) => {
	// Parsed regardless of Content-Type: production clients rely on it.
	const body = (await c.req.json()) as {
		content?: unknown;
		fileName?: unknown;
		lockfile?: unknown;
		checkVulnerabilities?: unknown;
	};
	const { content, fileName, lockfile, checkVulnerabilities } = body;
	if (
		checkVulnerabilities !== undefined &&
		typeof checkVulnerabilities !== "boolean"
	) {
		return c.json({ error: "Invalid checkVulnerabilities" }, 400);
	}

	if (!content || typeof content !== "string") {
		return c.json({ error: "Valid content is required" }, 400);
	}
	if (content.length > MAX_CONTENT_SIZE) {
		return c.json({ error: "Content too large (max 5MB)" }, 413);
	}

	if (
		fileName &&
		(typeof fileName !== "string" || fileName.length > MAX_FILENAME_LENGTH)
	) {
		return c.json({ error: "Invalid filename" }, 400);
	}

	if (lockfile !== undefined && !isLockfileInput(lockfile)) {
		return c.json({ error: "Invalid lockfile" }, 400);
	}

	const outcome = await analyzeManifest(
		content,
		typeof fileName === "string" ? fileName : undefined,
		c.req.raw.signal,
		lockfile,
		checkVulnerabilities,
	);

	switch (outcome.kind) {
		case "invalid-file-type":
			return c.json(
				{
					error: ALLOWED_FILE_TYPES,
				},
				400,
			);
		case "parse-error": {
			const detail =
				process.env.NODE_ENV === "development" ? `: ${outcome.message}` : "";
			return c.json({ error: `Failed to parse file content${detail}` }, 400);
		}
		case "too-many-packages":
			return c.json(
				{
					error: `Too many packages (max ${outcome.max} per analysis)`,
					count: outcome.count,
				},
				400,
			);
		case "ok":
			return c.json(outcome.result);
	}
});

// --- Single Package Lookup ---

app.get("/package/:registry/:name", async (c) => {
	// Hono already URL-decodes route params; decoding again here would corrupt
	// names containing a literal encoded "%" (e.g. "%2540" -> "@").
	const registry = c.req.param("registry");
	const name = c.req.param("name");
	const currentVersion = c.req.query("current");

	const outcome = await lookupPackage(
		registry,
		name,
		currentVersion,
		c.req.raw.signal,
	);

	switch (outcome.kind) {
		case "invalid-registry":
			return c.json(
				{ error: "Invalid registry", validRegistries: outcome.validRegistries },
				400,
			);
		case "invalid-name":
			return c.json({ error: outcome.message }, 400);
		case "not-found":
			return c.json(
				{
					error: "Package not found",
					name: outcome.name,
					registry: outcome.registry,
				},
				404,
			);
		case "upstream-error":
			c.header("Cache-Control", "no-store");
			return c.json(
				{
					error: outcome.error,
					name: outcome.name,
					registry: outcome.registry,
				},
				502,
			);
		case "ok":
			c.header(
				"Cache-Control",
				"public, s-maxage=300, stale-while-revalidate=60",
			);
			return c.json(outcome.result);
	}
});

// --- MCP (Streamable HTTP, stateless) ---

// One McpServer per request, no sessions: works across restarts and
// multiple instances. Serves both the 2026-07-28 protocol and 2025-era
// clients (stateless fallback; GET/DELETE answer 405). The body limit leaves
// room for the JSON-RPC envelope around a MAX_CONTENT_SIZE manifest.
const mcpHandler = createMcpHandler(() => createDepmanMcpServer(), {
	maxRequestBodySize: MAX_CONTENT_SIZE + 1024 * 1024,
	// Also called for rejected client requests (bad protocol version,
	// oversized body...), so log a one-line warning rather than a stack.
	onerror: (error) => {
		console.warn(`MCP: ${error.message}`);
	},
});

app.all("/mcp", (c) => mcpHandler.fetch(c.req.raw));
