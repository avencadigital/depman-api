import { FAILSAFE_SCHEMA, load } from "js-yaml";

const WORKFLOW_PATH = /^\.github\/workflows\/[\w.-]+\.ya?ml$/;
const OWNER = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i;
const REPO = /^[a-z0-9_.-]{1,100}$/i;
const TAG =
	/^([vV]?)(0|[1-9]\d{0,8})(?:\.(0|[1-9]\d{0,8}))?(?:\.(0|[1-9]\d{0,8}))?$/;

export interface GitHubActionsManifest {
	packageManager: "github-actions";
	dependencies: { name: string; requirement: string }[];
}

export function isGitHubActionsWorkflow(fileName?: string): boolean {
	return (
		fileName !== undefined &&
		!/[\r\n]/.test(fileName) &&
		WORKFLOW_PATH.test(fileName.replaceAll("\\", "/"))
	);
}

export function normalizeGitHubAction(name: string): string | undefined {
	if (name.length > 255 || /[^\w./-]/.test(name)) return;
	const [owner, repo, ...path] = name.split("/");
	if (
		!OWNER.test(owner) ||
		!repo ||
		!REPO.test(repo) ||
		repo.toLowerCase().endsWith(".git") ||
		[repo, ...path].some((part) => !part || part === "." || part === "..")
	)
		return;
	return [owner.toLowerCase(), repo.toLowerCase(), ...path].join("/");
}

function tagVersion(tag: string) {
	if (tag.length > 30 || /\s/.test(tag) || /^[\da-f]{7,40}$/i.test(tag)) return;
	const match = TAG.exec(tag);
	if (!match) return;
	const [, prefix, ...components] = match;
	const parts = components.filter((part) => part !== undefined).map(Number);
	return { prefix, parts };
}

export function compareGitHubActionTags(
	left: string,
	right: string,
): number | undefined {
	const a = tagVersion(left);
	const b = tagVersion(right);
	if (!a || !b || a.prefix !== b.prefix || a.parts.length !== b.parts.length)
		return;
	return compareParts(a.parts, b.parts);
}

function compareParts(left: number[], right: number[]): number {
	for (let i = 0; i < left.length; i++) {
		if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
	}
	return 0;
}

export function selectGitHubActionTag(
	tags: readonly string[],
	currentVersion?: string,
): string | undefined {
	const current =
		currentVersion === undefined ? undefined : tagVersion(currentVersion);
	if (
		currentVersion !== undefined &&
		(!current || !tags.includes(currentVersion))
	)
		return;
	let best: { tag: string; parts: number[] } | undefined;
	for (const tag of tags) {
		const version = tagVersion(tag);
		if (!version) continue;
		if (
			current &&
			(version.parts.length !== current.parts.length ||
				version.prefix !== current.prefix)
		)
			continue;
		const order = best
			? version.parts.length - best.parts.length ||
				compareParts(version.parts, best.parts)
			: 1;
		if (!best || order > 0 || (order === 0 && tag < best.tag))
			best = { tag, parts: version.parts };
	}
	return best?.tag;
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

export function fromGitHubActions(
	content: string,
	fileName?: string,
): GitHubActionsManifest | null {
	if (!isGitHubActionsWorkflow(fileName)) return null;
	let parsed: unknown;
	try {
		parsed = load(content, {
			schema: FAILSAFE_SCHEMA,
			maxDepth: 32,
			maxAliases: 0,
		});
	} catch {
		throw new Error("Invalid GitHub Actions workflow");
	}
	const jobs = record(record(parsed)?.jobs);
	if (!jobs) throw new Error("Expected GitHub Actions jobs");
	const dependencies: GitHubActionsManifest["dependencies"] = [];
	for (const value of Object.values(jobs)) {
		const job = record(value);
		if (!job || Object.hasOwn(job, "uses")) continue;
		const steps = job.steps;
		if (!Array.isArray(steps)) continue;
		for (const entry of steps) {
			const step = record(entry);
			if (!step || Object.hasOwn(step, "run") || typeof step.uses !== "string")
				continue;
			const [reference, requirement, ...extra] = step.uses.split("@");
			if (extra.length || !requirement || !tagVersion(requirement)) continue;
			const name = normalizeGitHubAction(reference);
			if (name) dependencies.push({ name, requirement });
		}
	}
	return { packageManager: "github-actions", dependencies };
}
