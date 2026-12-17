import { FAILSAFE_SCHEMA, load } from "js-yaml";

const HUB_HOSTS = new Set([
	"docker.io",
	"index.docker.io",
	"registry-1.docker.io",
]);
const COMPONENT = /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/;
const IMAGE_TAG = /^[\w][\w.-]{0,127}$/;

export interface DockerDependency {
	name: string;
	requirement: string;
	alias?: string;
}

export interface DockerManifest {
	packageManager: "docker";
	dependencies: DockerDependency[];
}

export function normalizeDockerRepository(name: string): string | undefined {
	if (name.length > 255) return;
	const pieces = name.split("/");
	if (pieces.length > 1 && HUB_HOSTS.has(pieces[0].toLowerCase()))
		pieces.shift();
	if (pieces.length === 1) pieces.unshift("library");
	if (pieces.length !== 2 || !pieces.every((part) => COMPONENT.test(part)))
		return;
	// A first component containing a dot denotes a host even without a port.
	if (pieces[0].includes(".") || pieces[0] === "localhost") return;
	return pieces.join("/");
}

export function dockerTagVersion(tag: string) {
	if (!IMAGE_TAG.test(tag)) return;
	const match =
		/^([vV]?)(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:\.(0|[1-9]\d*))?(?:-([a-zA-Z][a-zA-Z0-9._-]*))?$/.exec(
			tag,
		);
	if (!match) return;
	const [, prefix, major, minor, patch, variant = ""] = match;
	// Qualifiers such as RCs and nightly tags aren't stable variant names.
	if (
		/^(?:alpha|beta|rc|preview|pre|nightly|dev|snapshot|unstable|canary|edge)(?:$|[.\d_-])/i.test(
			variant,
		)
	)
		return;
	const parts = [major, minor, patch]
		.filter((part) => part !== undefined)
		.map(Number);
	if (!parts.every(Number.isSafeInteger)) return;
	return { parts, prefix, variant };
}

export function compareDockerTags(
	left: string,
	right: string,
): number | undefined {
	const a = dockerTagVersion(left);
	const b = dockerTagVersion(right);
	if (
		!a ||
		!b ||
		a.prefix !== b.prefix ||
		a.variant !== b.variant ||
		a.parts.length !== b.parts.length
	)
		return;
	for (let i = 0; i < a.parts.length; i++) {
		if (a.parts[i] !== b.parts[i]) return a.parts[i] < b.parts[i] ? -1 : 1;
	}
	return 0;
}

function imageDependency(
	reference: string,
	alias?: string,
): DockerDependency | undefined {
	if (/[@$\s]/.test(reference) || reference.toLowerCase() === "scratch") return;
	const separator = reference.lastIndexOf(":");
	const [repository, requirement] =
		separator > reference.lastIndexOf("/")
			? [reference.slice(0, separator), reference.slice(separator + 1)]
			: [reference, "latest"];
	const name = normalizeDockerRepository(repository);
	if (!name || !IMAGE_TAG.test(requirement)) return;
	return { name, requirement, ...(alias && { alias }) };
}

function heredocMarkers(instruction: string) {
	const body = /^\s*(?:ONBUILD\s+)?(?:RUN|COPY|ADD)\s+(.+)$/i
		.exec(instruction)?.[1]
		.trimStart();
	if (!body || body.startsWith("[")) return [];
	const words = body.match(/(?:[^\s"'\\]+|"[^"]*"|'[^']*'|\\.)+/g) ?? [];
	return words.flatMap((word) => {
		const match = /^\d*<<(-?)([^<].*)$/.exec(word);
		if (!match) return [];
		const delimiter = match[2].replace(
			/'([^']*)'|"([^"]*)"|\\(.)/g,
			(_, single, double, escaped) => single ?? double ?? escaped,
		);
		return [{ delimiter, stripTabs: match[1] === "-" }];
	});
}

function fromDockerfile(content: string): DockerDependency[] {
	const dependencies: DockerDependency[] = [];
	const stages = new Set<string>();
	const continued: string[] = [];
	const heredocs: { delimiter: string; stripTabs: boolean }[] = [];
	let parserDirectives = true;
	let escapeChar = "\\";
	for (const raw of content.split(/\r?\n/)) {
		const pending = heredocs[0];
		if (pending) {
			if (
				(pending.stripTabs ? raw.replace(/^\t+/, "") : raw) ===
				pending.delimiter
			)
				heredocs.shift();
			continue;
		}
		const line = raw.trimEnd();
		if (parserDirectives) {
			const directive = /^\s*#\s*(syntax|check|escape)\s*=\s*(.*?)\s*$/i.exec(
				line,
			);
			if (directive) {
				const [, key, value] = directive;
				if (key.toLowerCase() === "escape" && ["\\", "`"].includes(value))
					escapeChar = value;
				continue;
			}
			parserDirectives = false;
		}
		if (!line.trim() || /^\s*#/.test(line)) continue;
		if (line.endsWith(escapeChar) && !line.endsWith(escapeChar.repeat(2))) {
			continued.push(line.slice(0, -1));
			continue;
		}
		continued.push(line);
		const instruction = continued.join("");
		continued.length = 0;
		const match =
			/^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+([a-z0-9][a-z0-9_.-]*))?\s*$/i.exec(
				instruction,
			);
		if (match) {
			const [, reference, alias] = match;
			const dependency =
				!stages.has(reference.toLowerCase()) &&
				imageDependency(reference, alias);
			if (dependency) dependencies.push(dependency);
			if (alias) stages.add(alias.toLowerCase());
		} else {
			heredocs.push(...heredocMarkers(instruction));
		}
	}
	return dependencies;
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

export function fromDocker(
	content: string,
	fileName?: string,
): DockerManifest | null {
	const name = fileName?.toLowerCase();
	const compose = name
		? /^(?:docker-)?compose(?:[.-][\w.-]+)?\.ya?ml$/.test(name)
		: /^services\s*:/m.test(content);
	const dockerfile = name
		? /^(?:dockerfile(?:[.-][\w.-]+)?|[\w.-]+\.dockerfile)$/.test(name)
		: !compose && /^\s*FROM\s+/im.test(content);
	if (dockerfile)
		return { packageManager: "docker", dependencies: fromDockerfile(content) };
	if (!compose) return null;
	let parsed: unknown;
	try {
		parsed = load(content, {
			schema: FAILSAFE_SCHEMA,
			maxDepth: 32,
			maxAliases: 32,
		});
	} catch {
		throw new Error("Invalid Docker Compose file");
	}
	const services = record(record(parsed)?.services);
	if (!services) throw new Error("Expected Docker Compose services");
	const dependencies = Object.entries(services).flatMap(([alias, data]) => {
		const service = record(data);
		if (
			!service ||
			Object.hasOwn(service, "build") ||
			typeof service.image !== "string"
		)
			return [];
		const dependency = imageDependency(
			service.image,
			/^[a-zA-Z0-9_.-]{1,128}$/.test(alias) ? alias : undefined,
		);
		return dependency ? [dependency] : [];
	});
	return { packageManager: "docker", dependencies };
}
