import { SaxesParser, type SaxesTagNS } from "saxes";

export const NUGET_PACKAGE_NAME = /^[a-z0-9](?:[a-z0-9_.-]*[a-z0-9])?$/i;
export const MAX_NUGET_PACKAGE_NAME = 100;

function nugetVersion(value: string) {
	if (value.length > 128) return;
	const match =
		/^(\d+(?:\.\d+){0,3})(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i.exec(
			value,
		);
	if (!match) return;
	const components = match[1].split(".").map(Number);
	if (components.some((part) => part > 2_147_483_647)) return;
	return { components, prerelease: match[2]?.toLowerCase().split(".") };
}

function compareVersion(
	left: NonNullable<ReturnType<typeof nugetVersion>>,
	right: typeof left,
): number {
	for (let index = 0; index < 4; index++) {
		const order =
			(left.components[index] ?? 0) - (right.components[index] ?? 0);
		if (order) return order;
	}
	if (!left.prerelease || !right.prerelease)
		return Number(!left.prerelease) - Number(!right.prerelease);
	for (
		let index = 0;
		index < Math.min(left.prerelease.length, right.prerelease.length);
		index++
	) {
		const a = left.prerelease[index];
		const b = right.prerelease[index];
		if (a === b) continue;
		const aNumeric = /^\d+$/.test(a);
		const bNumeric = /^\d+$/.test(b);
		if (aNumeric && bNumeric) {
			if (BigInt(a) !== BigInt(b)) return BigInt(a) < BigInt(b) ? -1 : 1;
			continue;
		}
		if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
		return a < b ? -1 : 1;
	}
	return left.prerelease.length - right.prerelease.length;
}

function parseRequirement(requirement: string) {
	if (requirement.length > 260) return;
	const bare = nugetVersion(requirement);
	if (bare) {
		return {
			min: bare,
			includeMin: true,
			allowsPrerelease: !!bare.prerelease,
		};
	}
	const exact = /^\[([^,]+)\]$/.exec(requirement);
	if (exact) {
		const version = nugetVersion(exact[1].trim());
		if (!version) return;
		return {
			min: version,
			max: version,
			includeMin: true,
			includeMax: true,
			allowsPrerelease: !!version.prerelease,
		};
	}
	const range = /^([[(])([^,]*),([^,]*)([\])])$/.exec(requirement);
	if (!range) return;
	const minText = range[2].trim();
	const maxText = range[3].trim();
	const min = minText ? nugetVersion(minText) : undefined;
	const max = maxText ? nugetVersion(maxText) : undefined;
	const includeMin = range[1] === "[";
	const includeMax = range[4] === "]";
	if (
		(!min && (minText || includeMin)) ||
		(!max && (maxText || includeMax)) ||
		(!min && !max)
	)
		return;
	if (min && max) {
		const order = compareVersion(min, max);
		if (order > 0 || (order === 0 && !(includeMin && includeMax))) return;
	}
	return {
		min,
		max,
		includeMin,
		includeMax,
		allowsPrerelease: !!(min?.prerelease || max?.prerelease),
	};
}

export function validNugetRequirement(requirement: string): boolean {
	return !!parseRequirement(requirement);
}

export function nugetOutdated(
	requirement: string,
	latest: string,
): boolean | undefined {
	const range = parseRequirement(requirement);
	const candidate = nugetVersion(latest);
	if (!range || !candidate || (candidate.prerelease && !range.allowsPrerelease))
		return;
	if (range.min) {
		const low = compareVersion(candidate, range.min);
		if (low < 0 || (low === 0 && !range.includeMin)) return;
	}
	const high = range.max ? compareVersion(candidate, range.max) : -1;
	return high > 0 || (high === 0 && !range.includeMax);
}

export function nugetReleaseVersions(versions: string[]) {
	type Release = {
		value: string;
		version: NonNullable<ReturnType<typeof nugetVersion>>;
	};
	let latest: Release | undefined;
	let stable: Release | undefined;
	for (const value of versions) {
		const version = nugetVersion(value);
		if (!version) continue;
		if (!latest || compareVersion(version, latest.version) > 0)
			latest = { value, version };
		if (
			!version.prerelease &&
			(!stable || compareVersion(version, stable.version) > 0)
		)
			stable = { value, version };
	}
	return (
		latest && {
			latestVersion: stable?.value ?? "unknown",
			latestIncludingPrerelease: latest.value,
		}
	);
}

export function nugetLatestVersion(
	latest: string | undefined,
	stable: string,
	requirement?: string,
): string {
	return requirement && parseRequirement(requirement)?.allowsPrerelease
		? (latest ?? "unknown")
		: stable;
}

interface NugetDeclaration {
	name: string;
	requirement?: string;
	error?: string;
}

interface NugetManifest {
	packageManager: "nuget";
	dependencies: NugetDeclaration[];
}

const MSBUILD_NAMESPACE = "http://schemas.microsoft.com/developer/msbuild/2003";
const SDK =
	/^Microsoft\.NET\.Sdk(?:\.(?:Web|Worker|Razor|WindowsDesktop|BlazorWebAssembly|Publish))?$/;
const CONTEXT_ELEMENTS = new Set([
	"import",
	"sdk",
	"restoresources",
	"restoreadditionalprojectsources",
	"restorefallbackfolders",
	"restoreadditionalprojectfallbackfolders",
	"restoreconfigfile",
	"managepackageversionscentrally",
]);
const invalidProject = () => new Error("Invalid or unsupported .csproj XML");

function attribute(tag: SaxesTagNS, name: string) {
	return tag.attributes[name]?.value;
}

export function fromNuget(
	content: string,
	fileName?: string,
): NugetManifest | null {
	const hinted = fileName?.toLowerCase().endsWith(".csproj");
	if (
		!hinted &&
		(fileName ||
			!content.trimStart().startsWith("<") ||
			!/<(?:[\w.-]+:)?Project[\s/>]/.test(content))
	)
		return null;
	const parser = new SaxesParser({ xmlns: true });
	const dependencies: NugetDeclaration[] = [];
	const seen = new Set<string>();
	const ambiguous = new Set<string>();
	const stack: SaxesTagNS[] = [];
	let unsafeContext = false;
	let rootNamespace = "";
	let reference:
		| { tag: SaxesTagNS; declaration: NugetDeclaration; versions: string[] }
		| undefined;
	parser.on("doctype", () => {
		throw invalidProject();
	});
	parser.on("error", () => {
		throw invalidProject();
	});
	parser.on("opentag", (tag) => {
		const parent = stack.at(-1);
		stack.push(tag);
		if (stack.length > 64) throw invalidProject();
		if (!parent) {
			if (tag.local !== "Project" || (tag.uri && tag.uri !== MSBUILD_NAMESPACE))
				throw invalidProject();
			rootNamespace = tag.uri;
			const sdk = attribute(tag, "Sdk");
			if (sdk !== undefined && !SDK.test(sdk)) unsafeContext = true;
		}
		if (reference && parent?.local.toLowerCase() === "version")
			reference.declaration.error =
				"Unsupported NuGet package version metadata";
		if (tag.uri !== rootNamespace) return;
		const local = tag.local.toLowerCase();
		if (CONTEXT_ELEMENTS.has(local)) unsafeContext = true;
		if (reference) {
			if (local === "version" && parent === reference.tag) {
				reference.versions.push("");
				if (attribute(tag, "Condition") !== undefined)
					reference.declaration.error = "Conditional NuGet package version";
			}
			if (local === "versionoverride")
				reference.declaration.error =
					"Unsupported NuGet package version metadata";
			return;
		}
		if (local !== "packagereference") return;
		if (parent?.local === "ItemDefinitionGroup") unsafeContext = true;
		if (parent?.local !== "ItemGroup" || parent.uri !== rootNamespace) return;
		const operation = attribute(tag, "Update") ?? attribute(tag, "Remove");
		if (operation !== undefined) {
			if (NUGET_PACKAGE_NAME.test(operation))
				ambiguous.add(operation.toLowerCase());
			else unsafeContext = true;
		}
		const name = attribute(tag, "Include")?.trim();
		if (name && /[$%*;@?]/.test(name)) unsafeContext = true;
		if (
			!name ||
			name.length > MAX_NUGET_PACKAGE_NAME ||
			!NUGET_PACKAGE_NAME.test(name)
		)
			return;
		const id = name.toLowerCase();
		if (seen.has(id)) ambiguous.add(id);
		seen.add(id);
		const declaration: NugetDeclaration = { name };
		const metadata = Object.values(tag.attributes).filter(({ uri }) => !uri);
		const versions = metadata
			.filter(({ local }) => local.toLowerCase() === "version")
			.map(({ value }) => value);
		if (
			stack.length !== 3 ||
			stack.some((element) => attribute(element, "Condition") !== undefined) ||
			metadata.some(({ local }) =>
				["versionoverride", "exclude", "isimplicitlydefined"].includes(
					local.toLowerCase(),
				),
			)
		) {
			declaration.error = "Conditional or overridden NuGet package reference";
		}
		reference = {
			tag,
			declaration,
			versions,
		};
	});
	const appendVersion = (value: string) => {
		if (
			!reference ||
			stack.at(-1)?.local.toLowerCase() !== "version" ||
			stack.at(-1)?.uri !== rootNamespace ||
			stack.at(-2) !== reference.tag
		)
			return;
		const index = reference.versions.length - 1;
		if (reference.versions[index].length + value.length > 260) {
			reference.declaration.error = "NuGet package version is too long";
			return;
		}
		reference.versions[index] += value;
	};
	parser.on("text", appendVersion);
	parser.on("cdata", appendVersion);
	parser.on("closetag", (tag) => {
		stack.pop();
		if (tag !== reference?.tag) return;
		const { declaration, versions } = reference;
		const version = versions[0]?.trim();
		if (version && versions.length === 1 && validNugetRequirement(version))
			declaration.requirement = version;
		else
			declaration.error ??=
				"NuGet package version requires unsupported MSBuild context or syntax";
		dependencies.push(declaration);
		reference = undefined;
	});
	parser.write(content).close();
	for (const dependency of dependencies) {
		if (unsafeContext || ambiguous.has(dependency.name.toLowerCase()))
			dependency.error ??=
				"NuGet package source or version requires MSBuild context";
	}
	return { packageManager: "nuget", dependencies };
}
