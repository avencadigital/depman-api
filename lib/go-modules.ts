import { posix } from "node:path";
import * as semver from "semver";

const PUBLIC_HOSTS = new Set([
	"github.com",
	"gitlab.com",
	"bitbucket.org",
	"codeberg.org",
	"golang.org",
	"google.golang.org",
	"cloud.google.com",
	"go.uber.org",
	"gopkg.in",
	"go.etcd.io",
	"go.opentelemetry.io",
	"go.mongodb.org",
	"k8s.io",
	"sigs.k8s.io",
	"gorm.io",
	"rsc.io",
]);
export const GO_MODULE_PATH =
	/^[a-z0-9][a-z0-9.-]*\.[a-z0-9]+(?:\/[A-Za-z0-9._-]+)+$/;

export interface GoDependency {
	name: string;
	requirement?: string;
	indirect?: true;
	error?: string;
	excluded?: Set<string>;
}

export interface GoManifest {
	packageManager: "go";
	dependencies: GoDependency[];
}

export function usableGoPath(name: string): boolean {
	return (
		GO_MODULE_PATH.test(name) &&
		name
			.split("/")
			.every(
				(segment) =>
					!segment.startsWith(".") &&
					!segment.endsWith(".") &&
					!segment.includes("..") &&
					!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment),
			) &&
		!/\/v(?:[01]|0\d+)$/.test(name) &&
		(!name.startsWith("gopkg.in/") || /\.v(?:0|[1-9]\d*)$/.test(name)) &&
		!/\/v\d+\.\d+$/.test(name)
	);
}

export function publicGoModule(name: string): boolean {
	const segments = name.split("/");
	if (!PUBLIC_HOSTS.has(segments[0])) return false;
	if (
		["github.com", "gitlab.com", "bitbucket.org", "codeberg.org"].includes(
			segments[0],
		) &&
		segments.length < 3
	)
		return false;
	const patterns = [process.env.GOPRIVATE, process.env.GONOPROXY].flatMap(
		(value) => value?.split(",") ?? [],
	);
	return !patterns.some((value) => {
		const pattern = value.trim().replace(/\/+$/, "");
		if (!pattern) return false;
		const length = pattern.split("/").length;
		return (
			segments.length >= length &&
			posix.matchesGlob(segments.slice(0, length).join("/"), pattern)
		);
	});
}

function pinnedGoVersion(version: string): string | undefined {
	return /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+incompatible)?$/.test(
		version,
	) && semver.valid(version)
		? version
		: undefined;
}

export function goVersion(version: string): string | undefined {
	if (
		!pinnedGoVersion(version) ||
		/\d{14}-[0-9A-Za-z]+$/.test(version) ||
		version.endsWith("+incompatible")
	)
		return;
	return version;
}

export function goVersionMatchesPath(path: string, version: string): boolean {
	const valid = goVersion(version);
	if (!valid) return false;
	const major = semver.major(valid);
	const suffix = path.startsWith("gopkg.in/")
		? /\.v(\d+)$/.exec(path)
		: /\/v(\d+)$/.exec(path);
	return suffix ? major === Number(suffix[1]) : major <= 1;
}

export function goProxyUrl(name: string): string {
	const escaped = name.replace(
		/[A-Z]/g,
		(letter) => `!${letter.toLowerCase()}`,
	);
	return `https://proxy.golang.org/${escaped}/@v/list`;
}

const TOKEN = /"(?:[^"\\]|\\.)*"|`[^`]*`|\/\/.*|(?:(?!\/\/)[^\s"`])+|["`]/g;

function atom(token: string | undefined): string {
	if (!token) return "";
	if (token.startsWith("`")) return token.slice(1, -1);
	if (!token.startsWith('"')) return token;
	try {
		const value: unknown = JSON.parse(token);
		return typeof value === "string" ? value : "";
	} catch {
		return "";
	}
}

export function fromGo(content: string, fileName?: string): GoManifest | null {
	const hinted = fileName?.toLowerCase() === "go.mod";
	if (!hinted && (fileName || !/^\s*module[ \t]+\S/m.test(content)))
		return null;
	const requirements: Array<{
		name: string;
		version: string;
		indirect: boolean;
	}> = [];
	const replacements = new Map<string, Set<string>>();
	const exclusions = new Map<string, Set<string>>();
	let moduleSeen = false;
	let block: string | undefined;
	for (const line of content.split(/\r?\n/)) {
		const fields: string[] = line.match(TOKEN) ?? [];
		const comment = fields.at(-1)?.startsWith("//") ? fields.pop() : undefined;
		if (!fields.length) continue;
		if (fields.some((field) => field === '"' || field === "`")) {
			throw new Error("Invalid go.mod string");
		}
		const directive = block ?? fields.shift();
		if (
			!directive ||
			![
				"module",
				"go",
				"toolchain",
				"godebug",
				"tool",
				"ignore",
				"retract",
				"require",
				"replace",
				"exclude",
			].includes(directive)
		) {
			throw new Error("Invalid go.mod directive");
		}
		if (!block && fields.length === 1 && fields[0] === "(") {
			block = directive;
			continue;
		}
		if (block && fields.length === 1 && fields[0] === ")") {
			block = undefined;
			continue;
		}
		if (directive === "module") {
			if (block || moduleSeen || fields.length !== 1 || !atom(fields[0]))
				throw new Error("Invalid go.mod module directive");
			moduleSeen = true;
		} else if (directive === "require") {
			if (fields.length !== 2)
				throw new Error("Invalid go.mod require directive");
			requirements.push({
				name: atom(fields[0]),
				version: atom(fields[1]),
				indirect: /^\/\/\s*indirect\b/.test(comment ?? ""),
			});
		} else if (directive === "replace" || directive === "exclude") {
			const arrow = fields.indexOf("=>");
			if (
				directive === "replace"
					? (arrow !== 1 && arrow !== 2) || fields.length < arrow + 2
					: fields.length !== 2
			) {
				throw new Error("Invalid go.mod replace or exclude directive");
			}
			const name = atom(fields[0]);
			const version = arrow === 1 ? "*" : atom(fields[1]);
			if (!name || !version)
				throw new Error("Invalid go.mod replace or exclude directive");
			const map = directive === "replace" ? replacements : exclusions;
			const versions = map.get(name) ?? new Set<string>();
			versions.add(version);
			map.set(name, versions);
		}
	}
	if (!moduleSeen || block) throw new Error("Invalid go.mod");
	const prevented = new Map<string, Set<string>>();
	const dependencies: GoDependency[] = requirements.map(
		({ name, version, indirect }) => {
			const validName = name.length <= 512 && usableGoPath(name);
			const requirement = pinnedGoVersion(version);
			const replaced = replacements.get(name);
			const excluded = exclusions.get(name);
			if (!prevented.has(name) && (excluded || replaced)) {
				prevented.set(
					name,
					new Set([...(excluded ?? []), ...(replaced ?? [])]),
				);
			}
			let error: string | undefined;
			if (!validName) error = "Invalid Go module path";
			else if (replaced?.has("*") || replaced?.has(version))
				error = "Replaced Go modules are not supported";
			else if (excluded?.has(version))
				error = "This Go module version is excluded";
			else if (!publicGoModule(name))
				error = "Private or unsupported Go module host";
			else if (!requirement || !goVersionMatchesPath(name, version))
				error = "Unsupported Go module version";
			return {
				name: validName ? name : "unknown",
				requirement,
				...(indirect && { indirect: true }),
				error,
				excluded: prevented.get(name),
			};
		},
	);
	return { packageManager: "go", dependencies };
}
