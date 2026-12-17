import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MAX_CONCURRENT_REQUESTS } from "@/lib/constants";
import { getPackage, getPackages } from "@/lib/package-services";
import { resetState } from "./helpers";

beforeEach(resetState);
afterEach(() => vi.unstubAllGlobals());

it("reserves shared registry capacity while NuGet lookups are queued", async () => {
	const releaseNuget = Promise.withResolvers<void>();
	const releaseNpm = Promise.withResolvers<void>();
	const nugetFetch = vi.fn(async () => {
		await releaseNuget.promise;
		return Response.json({ data: ["1.0.0"] });
	});
	const npmFetch = vi.fn(async () => {
		await releaseNpm.promise;
		return new Response(null, { status: 404 });
	});
	vi.stubGlobal("fetch", (url: string) =>
		new URL(url).hostname === "registry.npmjs.org" ? npmFetch() : nugetFetch(),
	);

	const nuget = getPackages(
		Array.from({ length: MAX_CONCURRENT_REQUESTS }, (_, i) => ({
			name: `NugetPackage.${i}`,
			manager: "nuget",
		})),
	);
	await new Promise<void>((resolve) => setImmediate(resolve));
	const npm = getPackages(
		Array.from({ length: MAX_CONCURRENT_REQUESTS }, (_, i) => ({
			name: `npm-package-${i}`,
			manager: "npm",
		})),
	);
	try {
		await vi.waitFor(() =>
			expect(nugetFetch.mock.calls.length + npmFetch.mock.calls.length).toBe(
				MAX_CONCURRENT_REQUESTS,
			),
		);
		expect(nugetFetch).toHaveBeenCalledTimes(4);
		expect(npmFetch).toHaveBeenCalledTimes(MAX_CONCURRENT_REQUESTS - 4);

		releaseNpm.resolve();
		await npm;
		expect(npmFetch).toHaveBeenCalledTimes(MAX_CONCURRENT_REQUESTS);
		expect(nugetFetch).toHaveBeenCalledTimes(4);
	} finally {
		releaseNuget.resolve();
		releaseNpm.resolve();
		await Promise.all([nuget, npm]);
	}
});

it("coalesces queued NuGet lookups and honors each caller's cancellation", async () => {
	const release = Promise.withResolvers<void>();
	const fetch = vi.fn(async (_url: string) => {
		await release.promise;
		return Response.json({ data: ["1.0.0"] });
	});
	vi.stubGlobal("fetch", fetch);
	const busy = Array.from({ length: 4 }, (_, i) =>
		getPackage(`Busy.${i}`, "nuget"),
	);
	const controller = new AbortController();
	const leaving = getPackage("Shared", "nuget", { signal: controller.signal });
	const staying = getPackage("shared", "nuget");
	const abandoned = getPackage("Abandoned", "nuget", {
		signal: controller.signal,
	});
	try {
		await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
		controller.abort();
		expect(await leaving).toMatchObject({ message: "Request aborted" });
		expect(await abandoned).toMatchObject({ message: "Request aborted" });

		release.resolve();
		expect(await staying).toMatchObject({
			kind: "found",
			info: { latestVersion: "1.0.0" },
		});
		expect(fetch).toHaveBeenCalledTimes(5);
		expect(new URL(fetch.mock.calls[4][0]).searchParams.get("id")).toBe(
			"shared",
		);
	} finally {
		release.resolve();
		await Promise.all([...busy, leaving, staying, abandoned]);
	}
});
