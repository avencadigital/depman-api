// Single description of every response shape: Zod schemas, with the TS types
// derived from them. The schemas are the MCP outputSchema; the REST routes
// never parse with them (docs/MCP_PLAN.md section 5), so null vs undefined in
// the JSON stays untouched.

import * as z from "zod/v4";

export const PACKAGE_STATUS = {
	UP_TO_DATE: "up-to-date",
	OUTDATED: "outdated",
	ERROR: "error",
} as const;

export const packageManagerSchema = z.enum(["npm", "pip", "pub"]);
export const packageStatusSchema = z.enum(PACKAGE_STATUS);

export const versionDiffSchema = z.object({
	majorsBehind: z.number(),
	minorsBehind: z.number(),
	patchesBehind: z.number(),
	hasBreakingChanges: z.boolean(),
	urgency: z.enum(["none", "low", "medium", "high", "critical"]),
});

export const packageMetadataSchema = z.object({
	license: z.string().optional(),
	repository: z.string().optional(),
	deprecated: z.union([z.string(), z.boolean()]).optional(),
	// Where the notice was found: the latest release, or the package as a whole.
	deprecationScope: z.enum(["latest", "package"]).optional(),
	replacedBy: z.string().optional(),
	lastPublished: z.string().optional(),
	keywords: z.array(z.string()).optional(),
});

export const packageInfoSchema = z.object({
	name: z.string(),
	currentVersion: z.string(),
	latestVersion: z.string(),
	status: packageStatusSchema,
	packageManager: packageManagerSchema,
	description: z.string().optional(),
	homepage: z.string().optional(),
	error: z.string().optional(),
	versionDiff: versionDiffSchema.optional(),
	metadata: packageMetadataSchema.optional(),
});

export const packageAnalysisSummarySchema = z.object({
	total: z.number(),
	upToDate: z.number(),
	outdated: z.number(),
	errors: z.number(),
	// Counted independently of status: an up-to-date package can be deprecated.
	deprecated: z.number(),
});

export const packageAnalysisResponseSchema = z.object({
	packages: z.array(packageInfoSchema),
	summary: packageAnalysisSummarySchema,
});

export const packageLookupResultSchema = z.object({
	name: z.string(),
	registry: packageManagerSchema,
	latestVersion: z.string(),
	description: z.string().optional(),
	homepage: z.string().optional(),
	registryUrl: z.string(),
	checkedAt: z.string(),
	metadata: packageMetadataSchema.optional(),
	currentVersion: z.string().optional(),
	status: packageStatusSchema.optional(),
	versionDiff: versionDiffSchema.optional(),
});

export type PackageStatus = z.output<typeof packageStatusSchema>;
export type PackageManager = z.output<typeof packageManagerSchema>;
export type VersionDiff = z.output<typeof versionDiffSchema>;
export type PackageMetadata = z.output<typeof packageMetadataSchema>;
export type PackageInfo = z.output<typeof packageInfoSchema>;
export type PackageAnalysisResponse = z.output<
	typeof packageAnalysisResponseSchema
>;
export type PackageLookupResult = z.output<typeof packageLookupResultSchema>;
