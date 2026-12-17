// Matches direct npm-ecosystem dependencies to pnpm-lock.yaml and yarn.lock
// evidence, like npm-lockfile.ts does for package-lock.json. Anything missing,
// stale or ambiguous stays unknown: the name is simply left out. Resolution
// URLs are never read. No imports beyond js-yaml and semver, so the file can
// be copied into the VS Code extension as is.

import { FAILSAFE_SCHEMA, load } from "js-yaml";
import * as semver from "semver";

type Json = Record<string, unknown>;

// Real lockfiles stay far below this; bigger input is refused unread.
const MAX_CONTENT_LENGTH = 16 * 1024 * 1024;
const PNPM_GROUPS = [
	"dependencies",
	"devDependencies",
	"optionalDependencies",
] as const;
// Aliases, workspaces, paths, catalogs, patches and URLs are not semver ranges.
const UNSUPPORTED_RANGE =
	/^(npm|workspace|file|link|portal|patch|catalog|jsr|git|github|https?):/;

function asObject(value: unknown): Json | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Json)
		: undefined;
}

function own(record: Json | undefined, key: string): unknown {
	return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

// Every scalar stays a string (no 1.10 -> 1.1), and anchors are refused.
function loadYaml(content: string): Json | undefined {
	try {
		return asObject(
			load(content, { schema: FAILSAFE_SCHEMA, maxAliases: 0, maxDepth: 32 }),
		);
	} catch {
		return undefined;
	}
}

/** Locked version of one declaration, or undefined when unknown or ambiguous. */
type Lookup = (name: string, range: string) => string | undefined;

// A pnpm suffix can contain nested peers. Require complete peer references so
// patches and malformed suffixes do not look like plain registry resolutions.
function pnpmRegistryVersion(reference: string): string | undefined {
	const suffix = reference.indexOf("(");
	if (suffix === -1) return reference;
	const peer = /\((?:@[\w.-]+\/)?[\w.-]+@(\d[^()\s]*)(?=[()])/y;
	let depth = 0;
	let index = suffix;
	while (index < reference.length) {
		if (reference[index] === "(") {
			peer.lastIndex = index;
			const match = peer.exec(reference);
			if (!match || !semver.valid(match[1])) return undefined;
			depth++;
			index = peer.lastIndex;
		} else if (reference[index] === ")" && depth > 0) {
			depth--;
			index++;
		} else {
			return undefined;
		}
	}
	return depth === 0 ? reference.slice(0, suffix) : undefined;
}

// pnpm v6 and v9: importers.<path>.<group>.<name> = { specifier, version }.
// v6 single-project locks keep the groups at the top level instead.
function pnpmLookup(content: string, importer: string): Lookup | undefined {
	const lock = loadYaml(content);
	const lockfileVersion = own(lock, "lockfileVersion");
	if (
		typeof lockfileVersion !== "string" ||
		!/^(6|9)\.\d+$/.test(lockfileVersion)
	)
		return undefined;
	const importers = asObject(own(lock, "importers"));
	const project = importers
		? asObject(own(importers, importer))
		: importer === "."
			? lock
			: undefined;
	if (!project) return undefined;
	return (name, range) => {
		let found: string | undefined;
		for (const group of PNPM_GROUPS) {
			const entry = asObject(own(asObject(own(project, group)), name));
			if (!entry) continue;
			if (own(entry, "specifier") !== range) return undefined;
			const version = own(entry, "version");
			if (typeof version !== "string") return undefined;
			const bare = pnpmRegistryVersion(version);
			if (bare === undefined) return undefined;
			if (found !== undefined && found !== bare) return undefined;
			found = bare;
		}
		return found;
	};
}

// Yarn classic: `"a@^1.0.0", a@~1.2.0:` headers, then `  version "1.2.3"`.
function yarnClassicLookup(content: string): Lookup {
	const versions = new Map<string, string | null>();
	let selectors: string[] = [];
	for (const line of content.split(/\r?\n/)) {
		if (line === "" || line.startsWith("#")) continue;
		if (!/^\s/.test(line)) {
			selectors = line.endsWith(":") ? splitSelectors(line.slice(0, -1)) : [];
			continue;
		}
		const match = /^ {2}version:? +(.+)$/.exec(line);
		if (!match || selectors.length === 0) continue;
		const version = unquote(match[1].trim());
		for (const selector of selectors) record(versions, selector, version);
		selectors = [];
	}
	return (name, range) => versions.get(`${name}@${range}`) ?? undefined;
}

// Yarn Berry: YAML keyed by `"a@npm:^1.0.0, a@npm:~1.2.0"` with a resolution.
function yarnBerryLookup(lock: Json): Lookup {
	const versions = new Map<string, string | null>();
	for (const [key, value] of Object.entries(lock)) {
		if (key === "__metadata") continue;
		const entry = asObject(value);
		const version = own(entry, "version");
		const resolution = own(entry, "resolution");
		if (typeof version !== "string" || typeof resolution !== "string") continue;
		for (const selector of key.split(",")) {
			const descriptor = selector.trim();
			const at = descriptor.indexOf("@npm:", 1);
			const name = descriptor.slice(0, at);
			// The resolution must be the plain registry package, not a patch.
			if (at > 0 && resolution === `${name}@npm:${version}`)
				record(versions, descriptor, version);
		}
	}
	return (name, range) => versions.get(`${name}@npm:${range}`) ?? undefined;
}

// A selector listed under two entries is ambiguous: null blocks it for good.
function record(map: Map<string, string | null>, key: string, value: string) {
	const previous = map.get(key);
	map.set(key, previous === undefined || previous === value ? value : null);
}

function unquote(value: string): string {
	if (!value.startsWith('"')) return value;
	try {
		const parsed: unknown = JSON.parse(value);
		return typeof parsed === "string" ? parsed : "";
	} catch {
		return "";
	}
}

function splitSelectors(header: string): string[] {
	const selectors: string[] = [];
	for (const match of header.matchAll(/"(?:[^"\\]|\\.)*"|[^,]+/g)) {
		const selector = unquote(match[0].trim());
		if (selector) selectors.push(selector);
	}
	return selectors;
}

function yarnLookup(content: string): Lookup | undefined {
	// Berry always records __metadata; classic files are not YAML.
	if (!/^__metadata:/m.test(content)) return yarnClassicLookup(content);
	const lock = loadYaml(content);
	return lock && asObject(own(lock, "__metadata"))
		? yarnBerryLookup(lock)
		: undefined;
}

/**
 * Returns the locked version of each direct dependency whose pnpm or Yarn
 * lockfile entry matches its declaration exactly and unambiguously. `importer`
 * selects the pnpm workspace project (ignored for yarn.lock). Never throws.
 */
export function alternativeLockedVersions(
	fileName: "pnpm-lock.yaml" | "yarn.lock",
	content: string,
	dependencies: Record<string, string>,
	importer = ".",
): Record<string, string> {
	const locked: Record<string, string> = {};
	if (typeof content !== "string" || content.length > MAX_CONTENT_LENGTH)
		return locked;
	const lookup =
		fileName === "pnpm-lock.yaml"
			? pnpmLookup(content, importer)
			: fileName === "yarn.lock"
				? yarnLookup(content)
				: undefined;
	if (!lookup) return locked;

	for (const [name, range] of Object.entries(dependencies)) {
		if (typeof range !== "string" || UNSUPPORTED_RANGE.test(range)) continue;
		const validRange = semver.validRange(range);
		if (!validRange) continue;
		const version = lookup(name, range);
		if (!version || semver.valid(version) !== version) continue;
		if (!semver.satisfies(version, validRange)) continue;
		Object.defineProperty(locked, name, {
			value: version,
			enumerable: true,
			writable: true,
			configurable: true,
		});
	}
	return locked;
}
