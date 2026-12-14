import * as yaml from "js-yaml";
import type { PackageManager } from "./types";

export interface ParsedManifest {
	packageManager: PackageManager;
	/** dependencies merged with dev/peer/optional ones; later keys win. */
	dependencies: Record<string, string>;
}

// Keeps only `name: "version"` pairs from a dependency section. npm only
// allows string specifiers; anything else (a string or array section, object
// or numeric versions) would otherwise leak into the response as bogus
// packages or non-string versions.
function stringEntries(section: unknown): Record<string, string> {
	if (typeof section !== "object" || section === null || Array.isArray(section))
		return {};
	return Object.fromEntries(
		Object.entries(section).filter(
			([, version]) => typeof version === "string",
		),
	);
}

// Reduces a requirements.txt line to its "name<specifier>" part: drops inline
// comments (" # ..."), environment markers ("; python_version ..."), per-line
// options such as --hash, and a trailing line-continuation backslash.
function stripRequirementNoise(line: string): string {
	return line
		.trim()
		.replace(/\s+#.*$/, "")
		.split(";")[0]
		.replace(/\s+--\S.*$/, "")
		.replace(/\\$/, "")
		.trim();
}

// Each format returns null when the content isn't that format.
function fromPackageJson(
	content: string,
	fileName?: string,
): ParsedManifest | null {
	const hinted = !!fileName?.toLowerCase().includes("package.json");
	try {
		const parsed = JSON.parse(content) as Record<string, unknown> | null;
		if (
			!hinted &&
			!(
				typeof parsed === "object" &&
				parsed !== null &&
				("dependencies" in parsed ||
					"devDependencies" in parsed ||
					"peerDependencies" in parsed ||
					("name" in parsed && "version" in parsed))
			)
		)
			return null;
		// Non-null: unhinted content passed the check above; hinted `null` throws
		// here and is reported as a parse failure, as before.
		const manifest = parsed as Record<string, unknown>;
		// peerDependencies/optionalDependencies are folded into the
		// devDependencies bucket so a manifest that only declares them
		// doesn't silently yield zero packages.
		return {
			packageManager: "npm",
			dependencies: {
				...stringEntries(manifest.dependencies),
				...stringEntries(manifest.devDependencies),
				...stringEntries(manifest.peerDependencies),
				...stringEntries(manifest.optionalDependencies),
			},
		};
	} catch (error) {
		if (!hinted) return null;
		throw new Error(
			`Failed to parse package.json: ${error instanceof Error ? error.message : "Unknown error"}`,
		);
	}
}

function parseRequirements(content: string): ParsedManifest {
	const dependencies: Record<string, string> = {};
	for (const line of content.split("\n")) {
		const trimmed = stripRequirementNoise(line);
		if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("-"))
			continue;
		// Direct references ("name @ https://...") have no registry version.
		const direct = trimmed.match(/^([\w.-]+)(?:\[[^\]]+\])?\s*@\s*\S/);
		if (direct) {
			dependencies[direct[1]] = "url";
			continue;
		}
		if (trimmed.includes("@") || /^(?:https?:\/\/|git\+)/i.test(trimmed))
			continue;
		// The requirement is passed through raw ("==2.28.0", ">=1.26,<2", or ""
		// when unpinned); lib/version-utils owns what it means.
		const start = trimmed.search(/==|~=|!=|[<>]/);
		const head = start < 0 ? trimmed : trimmed.slice(0, start);
		const name = head.replace(/\[[^\]]+\]\s*$/, "").trim();
		if (name) dependencies[name] = start < 0 ? "" : trimmed.slice(start);
	}
	return { packageManager: "pip", dependencies };
}

function fromRequirements(
	content: string,
	fileName?: string,
): ParsedManifest | null {
	if (!fileName?.toLowerCase().includes("requirements")) {
		const lines = content
			.split("\n")
			.filter((line) => line.trim() && !line.trim().startsWith("#"));
		if (lines.length === 0 && content.trim()) lines.push(content.trim());
		const pipPattern =
			/^(?:[\w.-]+\s*(?:(?:===?|[<>]=?|~=|!=)\s*\d|@\s*\S)|[\w.-]+\[[\w,]+\]|-e\s+|git\+)/;
		if (!lines.some((line) => pipPattern.test(line.trim()))) return null;
	}
	return parseRequirements(content);
}

function fromPubspec(
	content: string,
	fileName?: string,
): ParsedManifest | null {
	if (!fileName?.toLowerCase().includes("pubspec")) {
		const hasYamlStructure =
			content.includes("dependencies:") ||
			content.includes("dev_dependencies:");
		const hasDartFields =
			content.includes("name:") ||
			content.includes("version:") ||
			content.includes("sdk: flutter");
		if (!(hasYamlStructure && hasDartFields)) return null;
	}

	let doc: Record<string, unknown>;
	try {
		doc = yaml.load(content) as Record<string, unknown>;
	} catch (error) {
		throw new Error(
			`Failed to parse pubspec.yaml: ${error instanceof Error ? error.message : "Unknown error"}`,
		);
	}

	const extractDeps = (section: unknown): Record<string, string> => {
		if (!section || typeof section !== "object") return {};
		const deps: Record<string, string> = {};
		for (const [name, value] of Object.entries(
			section as Record<string, unknown>,
		)) {
			if (name === "flutter" || name === "flutter_test") continue;
			if (typeof value === "string") {
				deps[name] = value;
			} else if (value === null || value === undefined) {
				deps[name] = "any";
			} else if (typeof value === "object" && "hosted" in value) {
				// { hosted: ..., version: "^1.0.0" } — pinned to pub.dev (or a
				// custom hosted registry) with an explicit version constraint.
				const version = (value as Record<string, unknown>).version;
				if (typeof version === "string") deps[name] = version;
			}
			// skip git/path/sdk dependencies without a hosted+version pair
		}
		return deps;
	};

	return {
		packageManager: "pub",
		dependencies: {
			...extractDeps(doc.dependencies),
			...extractDeps(doc.dev_dependencies),
		},
	};
}

// Detection order matters: the first format that recognizes the content wins.
const formats = [fromPackageJson, fromRequirements, fromPubspec];

export function parseManifest(
	content: string,
	fileName?: string,
): ParsedManifest {
	for (const parse of formats) {
		const result = parse(content, fileName);
		if (result) return result;
	}
	const trimmed = content.trim();
	if (trimmed.length === 0) throw new Error("File content is empty");
	if (trimmed.startsWith("{")) {
		try {
			JSON.parse(trimmed);
		} catch {
			throw new Error("Invalid JSON format - file may be corrupted");
		}
		throw new Error(
			"Valid JSON but it doesn't look like a package.json (no dependencies, devDependencies, peerDependencies, or name+version fields)",
		);
	}
	if (/^[\w-]+(==|>=|<=|~=|!=|>|<)[\d.]+/.test(trimmed))
		return parseRequirements(content);
	throw new Error(
		"Unable to detect file type. Supported formats: package.json, requirements.txt, pubspec.yaml",
	);
}
