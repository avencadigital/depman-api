// Single description of every response shape: Zod schemas, with the TS types
// derived from them. The schemas are the MCP outputSchema; the REST routes
// never parse with them (docs/MCP_PLAN.md section 5), so null vs undefined in
// the JSON stays untouched.

import * as z from "zod/v4";
import { MAX_CONTENT_SIZE } from "./constants";

export const lockfileSchema = z.object({
	fileName: z.enum([
		"package-lock.json",
		"pnpm-lock.yaml",
		"yarn.lock",
		"Cargo.lock",
	]),
	content: z.string().max(MAX_CONTENT_SIZE),
	importer: z.string().min(1).max(1024).optional(),
});
export type LockfileInput = z.output<typeof lockfileSchema>;

export const PACKAGE_STATUS = {
	UP_TO_DATE: "up-to-date",
	OUTDATED: "outdated",
	ERROR: "error",
} as const;

export const packageManagerSchema = z.enum([
	"npm",
	"pip",
	"pub",
	"composer",
	"cargo",
	"go",
	"docker",
	"nuget",
	"github-actions",
]);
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

export const advisorySchema = z.object({
	id: z.string(),
	// Built from the validated id, never taken from the advisory.
	url: z.string(),
	summary: z.string().optional(),
	severity: z.string().optional(),
	// Only the ranges of this package that contain the locked version.
	affectedRanges: z.array(z.string()).optional(),
	fixedVersions: z.array(z.string()).optional(),
});

// Present only when checkVulnerabilities is requested. "clear" means OSV had
// no advisory for the locked version at check time, not that it is safe.
export const packageSecuritySchema = z.object({
	status: z.enum(["unknown", "clear", "affected", "error"]),
	advisories: z.array(advisorySchema),
	// Some advisory data or fix checks could not be completed.
	incomplete: z.boolean().optional(),
	// Smallest newer release without known advisories when verified with OSV.
	recommendedFix: z.string().optional(),
	// True when recommendedFix is outside the declared range.
	requiresManifestChange: z.boolean().optional(),
});

export const packageInfoSchema = z.object({
	name: z.string(),
	alias: z.string().optional(),
	indirect: z.literal(true).optional(),
	dependencyKind: z.enum(["normal", "dev", "build", "workspace"]).optional(),
	target: z.string().optional(),
	currentVersion: z.string(),
	// The full validated pip or Cargo requirement.
	declaredRange: z.string().optional(),
	// From direct lockfile evidence. Absent for missing, stale or ambiguous resolutions.
	lockedVersion: z.string().optional(),
	// Highest eligible release the declared range allows, never below
	// lockedVersion. Only present together with lockedVersion.
	latestWithinRange: z.string().optional(),
	// Deprecation notice of the locked release itself.
	lockedDeprecated: z.union([z.string(), z.literal(true)]).optional(),
	// The crates.io index marks this directly resolved Cargo.lock release as yanked.
	lockedYanked: z.literal(true).optional(),
	latestVersion: z.string(),
	status: packageStatusSchema,
	packageManager: packageManagerSchema,
	description: z.string().optional(),
	homepage: z.string().optional(),
	error: z.string().optional(),
	versionDiff: versionDiffSchema.optional(),
	metadata: packageMetadataSchema.optional(),
	security: packageSecuritySchema.optional(),
});

export const packageAnalysisSummarySchema = z.object({
	total: z.number(),
	upToDate: z.number(),
	outdated: z.number(),
	errors: z.number(),
	// Counted independently of status: an up-to-date package can be deprecated.
	deprecated: z.number(),
	// Packages with security.status "affected"; only with checkVulnerabilities.
	vulnerable: z.number().optional(),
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
export type Advisory = z.output<typeof advisorySchema>;
export type PackageSecurity = z.output<typeof packageSecuritySchema>;
export type PackageAnalysisResponse = z.output<
	typeof packageAnalysisResponseSchema
>;
export type PackageLookupResult = z.output<typeof packageLookupResultSchema>;
