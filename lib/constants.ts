import { GO_MODULE_PATH, goProxyUrl } from "./go-modules";
import type { PackageManager } from "./types";

// ---------------------------------------------------------------------------
// API request limits
// ---------------------------------------------------------------------------

export const DEFAULT_TIMEOUT = 10_000;
export const MAX_CONCURRENT_REQUESTS = 10;
// Tighter timeout for the batch analysis flow (many packages, p-limit only
// caps concurrency): keeps a single slow/unresponsive registry from
// serializing a 10s-timeout x 3-attempt worst case across the whole queue.
export const BATCH_TIMEOUT = 5_000;

// ---------------------------------------------------------------------------
// OSV vulnerability lookups (opt-in, lib/osv.ts)
// ---------------------------------------------------------------------------

export const OSV_API_URL = "https://api.osv.dev/v1";
export const OSV_TIMEOUT = 10_000;
// Queries per querybatch call; the manifest cap keeps a request to a few calls.
export const OSV_BATCH_SIZE = 500;
// Distinct advisories whose details are fetched per analysis.
export const MAX_OSV_ADVISORIES_PER_ANALYSIS = 200;
export const MAX_ADVISORIES_PER_PACKAGE = 50;
// Fix candidates verified per package, within and above the declared range.
export const OSV_FIX_CANDIDATES = 3;

// ---------------------------------------------------------------------------
// Upload / input validation
// ---------------------------------------------------------------------------

export const MAX_CONTENT_SIZE = 5 * 1024 * 1024;
export const MAX_FILENAME_LENGTH = 255;
export const ALLOWED_EXTENSIONS = [".json", ".txt", ".yaml", ".yml", ".toml"];
export const ALLOWED_FILE_TYPES =
	"Invalid file type. Allowed: .json, .txt, .yaml, .yml, .toml, go.mod, Dockerfile";
export const MAX_PACKAGES_PER_ANALYSIS = 500;

// ---------------------------------------------------------------------------
// Rate limiting (per-instance, in-memory — see lib/rate-limiter.ts)
// ---------------------------------------------------------------------------

export const RATE_LIMIT_WINDOW_MS = 60_000;
export const RATE_LIMIT_MAX_REQUESTS = 30;
export const RATE_LIMIT_MAX_TRACKED_KEYS = 5000;
export const MCP_RATE_LIMIT_MAX_REQUESTS = 120;

// ---------------------------------------------------------------------------
// Registry mappings
// ---------------------------------------------------------------------------

export const VALID_REGISTRIES: Record<string, PackageManager> = {
	npm: "npm",
	pip: "pip",
	pypi: "pip",
	pub: "pub",
	dart: "pub",
	flutter: "pub",
	composer: "composer",
	packagist: "composer",
	cargo: "cargo",
	"crates.io": "cargo",
	go: "go",
	golang: "go",
	docker: "docker",
	dockerhub: "docker",
};

export const MAX_PACKAGE_NAME_LENGTH: Record<PackageManager, number> = {
	npm: 214,
	pip: 128,
	pub: 64,
	composer: 214,
	cargo: 64,
	go: 512,
	docker: 255,
};

export const PACKAGE_NAME_PATTERNS: Record<PackageManager, RegExp> = {
	npm: /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i,
	pip: /^[a-zA-Z0-9]([a-zA-Z0-9._-]*[a-zA-Z0-9])?$/,
	pub: /^[a-z][a-z0-9_]*$/,
	composer:
		/^[a-z0-9]+(?:[_.-][a-z0-9]+)*\/[a-z0-9]+(?:(?:[_.]|-{1,2})[a-z0-9]+)*$/,
	cargo: /^[a-z][a-z0-9_-]*$/i,
	go: GO_MODULE_PATH,
	docker: /^[a-z0-9._/-]+$/,
};

// ---------------------------------------------------------------------------
// Registry URLs (single source of truth)
// ---------------------------------------------------------------------------

function encodeNpmName(name: string): string {
	// npm scoped packages (@scope/name) keep the "/" as a path separator;
	// only the segments themselves need encoding.
	return name.split("/").map(encodeURIComponent).join("/");
}

export const CRATES_USER_AGENT = "Dep-Man (+https://depman.cloud)";

export const REGISTRY_API_URLS: Record<
	Exclude<PackageManager, "docker">,
	(name: string) => string
> = {
	npm: (name) => `https://registry.npmjs.org/${encodeNpmName(name)}`,
	pip: (name) => `https://pypi.org/pypi/${encodeURIComponent(name)}/json`,
	pub: (name) => `https://pub.dev/api/packages/${encodeURIComponent(name)}`,
	composer: (name) => `https://repo.packagist.org/p2/${name}.json`,
	cargo: (name) =>
		`https://crates.io/api/v1/crates/${encodeURIComponent(name)}`,
	go: goProxyUrl,
};

export const REGISTRY_WEB_URLS: Record<
	PackageManager,
	(name: string) => string
> = {
	npm: (name) => `https://www.npmjs.com/package/${name}`,
	pip: (name) => `https://pypi.org/project/${name}/`,
	pub: (name) => `https://pub.dev/packages/${name}`,
	composer: (name) => `https://packagist.org/packages/${name}`,
	cargo: (name) => `https://crates.io/crates/${name}`,
	go: (name) => `https://pkg.go.dev/${name}`,
	docker: (name) =>
		name.startsWith("library/")
			? `https://hub.docker.com/_/${name.slice("library/".length)}`
			: `https://hub.docker.com/r/${name}`,
};
