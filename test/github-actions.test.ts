import { describe, expect, it } from "vitest";
import {
	compareGitHubActionTags,
	fromGitHubActions,
	isGitHubActionsWorkflow,
	normalizeGitHubAction,
	selectGitHubActionTag,
} from "../lib/github-actions";

const path = ".github/workflows/ci.yaml";

describe("GitHub Actions workflow parser", () => {
	it("recognizes safe workflow basenames and Windows separators", () => {
		expect(isGitHubActionsWorkflow(path)).toBe(true);
		expect(isGitHubActionsWorkflow(".github\\workflows\\ci.yml")).toBe(true);
		expect(
			fromGitHubActions("jobs: {}", ".github/workflows/produção 1.yaml"),
		).toEqual({
			packageManager: "github-actions",
			dependencies: [],
		});
		for (const item of [
			undefined,
			"ci.yml",
			"/.github/workflows/ci.yml",
			"x/.github/workflows/ci.yml",
			".github/workflows/nested/ci.yml",
			".github/workflows/nested\\ci.yml",
			".github/workflows/../ci.yml",
			".github/workflows/ci\u0000.yml",
			".github/workflows/ci\u0085.yml",
			".github/workflows/ci\u2028.yml",
			".github/workflows/ci.yml\n",
		]) {
			expect(isGitHubActionsWorkflow(item)).toBe(false);
			expect(fromGitHubActions("jobs: {}", item)).toBeNull();
		}
	});

	it("extracts only external action step uses with comparable refs", () => {
		const content = `
on: [push]
uses: root/ignored@v9
jobs:
  reusable:
    uses: private/project/.github/workflows/build.yml@v2
    steps:
      - uses: malformed/job@v3
  build:
    steps:
      - uses: "Actions/Set-Up/Sub/Tool@v3.2"
        with:
          uses: input/ignored@v8
      - uses: "actions/checkout@V4.2.1"
      - uses: "actions/cache@4"
      - uses: "actions/cache@v1.0.0-alpha"
      - uses: actions/cache@e5ce3b76e1ffb6a35dabb9ae56b3591ca5c9cc91
      - uses: actions/cache@1234567
      - uses: actions/cache@main
      - uses: actions/cache@release/v2
      - uses: "./private-action@v4"
      - uses: "$/private-action@v4"
      - uses: "docker://private.example/pipeline@v4"
      - uses: 'actions/cache@\${{ inputs.version }}'
      - uses: https://private.example/attacker/action@v4
      - uses: owner/repo/../private@v1
      - uses: owner/repo@v4
        run: echo ignored
      - run: |
          uses: script/ignored@v9
      # - uses: comment/ignored@v9
`;
		expect(fromGitHubActions(content, path)).toEqual({
			packageManager: "github-actions",
			dependencies: [
				{ name: "actions/set-up/Sub/Tool", requirement: "v3.2" },
				{ name: "actions/checkout", requirement: "V4.2.1" },
				{ name: "actions/cache", requirement: "4" },
			],
		});
	});

	it("rejects alias expansion, invalid YAML, and unexpected documents", () => {
		expect(() => fromGitHubActions("jobs: &jobs {loop: *jobs}", path)).toThrow(
			"Invalid GitHub Actions workflow",
		);
		expect(() => fromGitHubActions("jobs: [broken", path)).toThrow(
			"Invalid GitHub Actions workflow",
		);
		expect(() => fromGitHubActions("foo: {}", path)).toThrow(
			"Expected GitHub Actions jobs",
		);
	});

	it("validates all segments and preserves the action subpath case", () => {
		expect(normalizeGitHubAction("OWNER/Repo/Do-It")).toBe("owner/repo/Do-It");
		for (const item of [
			"https://private.example/action",
			"owner/repo.git",
			"owner/..",
			"owner/repo/.",
			"owner/repo/",
			"owner/repo/%2e%2e",
			"owner/repo?secret=1",
			"owner/repo\n",
		])
			expect(normalizeGitHubAction(item)).toBeUndefined();
	});
});

describe("GitHub Actions tag selection", () => {
	it("preserves current prefix and precision, and requires exact tag evidence", () => {
		const tags = [
			"v1",
			"v2",
			"v9.1",
			"v10.1",
			"v10.2.0",
			"v20.0.0-rc.1",
			"V99",
			"100",
		];
		expect(selectGitHubActionTag(tags, "v1")).toBe("v2");
		expect(selectGitHubActionTag(tags, "v9.1")).toBe("v10.1");
		expect(selectGitHubActionTag(tags, "v3")).toBeUndefined();
		expect(selectGitHubActionTag(tags, "v10.2.0")).toBe("v10.2.0");
		expect(selectGitHubActionTag(tags, "main")).toBeUndefined();
		expect(selectGitHubActionTag(tags, "v20.0.0-rc.1")).toBeUndefined();
		expect(selectGitHubActionTag(tags)).toBe("v10.2.0");
		expect(compareGitHubActionTags("v9.10", "v9.2")).toBe(1);
		expect(compareGitHubActionTags("v9.10", "v9")).toBeUndefined();
		expect(compareGitHubActionTags("V9", "v9")).toBeUndefined();
	});

	it("falls back to the most precise numeric tags when no current tag is supplied", () => {
		expect(selectGitHubActionTag(["v3", "v1", "v2", "main"])).toBe("v3");
		expect(selectGitHubActionTag(["v4.2", "v4.10", "v5"])).toBe("v4.10");
		expect(selectGitHubActionTag(["v3", "v2.0.0-rc.1"])).toBe("v3");
		expect(selectGitHubActionTag(["main", "v2.0.0-rc.1"])).toBeUndefined();
	});
});
