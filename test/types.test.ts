// The schemas in lib/types.ts are the single description of the response
// shapes. Parsing real service output must succeed and change nothing.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { analyzeManifest, lookupPackage } from "@/lib/analysis-service";
import {
	packageAnalysisResponseSchema,
	packageLookupResultSchema,
} from "@/lib/types";
import { registryFetch, resetState } from "./helpers";

beforeAll(() => {
	vi.stubGlobal("fetch", registryFetch);
});
afterAll(() => {
	vi.unstubAllGlobals();
});
beforeEach(resetState);

describe("response schemas", () => {
	it("accept analyzeManifest output unchanged, including error entries", async () => {
		const content = JSON.stringify({
			dependencies: { hono: "^4.0.0", "broken-pkg": "1.0.0" },
		});
		const outcome = await analyzeManifest(content, "package.json");
		if (outcome.kind !== "ok") throw new Error(outcome.kind);
		expect(outcome.result.summary.errors).toBe(1);
		expect(packageAnalysisResponseSchema.parse(outcome.result)).toEqual(
			outcome.result,
		);
	});

	it("accept lookupPackage output unchanged", async () => {
		const outcome = await lookupPackage("npm", "hono", "3.0.0");
		if (outcome.kind !== "ok") throw new Error(outcome.kind);
		expect(packageLookupResultSchema.parse(outcome.result)).toEqual(
			outcome.result,
		);
	});
});
