# Dep-Man implementation tracker

Started 2026-12-17. This checklist follows the agreed implementation order.
Item numbers differ from [roadmap](ROADMAP.md) release numbers. A check means
implemented and verified locally. Publication is tracked separately.

Active scope from item 3 onward is REST, MCP and VS Code. Chrome work is
[deferred](#chrome-follow-up) and does not block these items. Completed Chrome
checks below describe earlier local work only.

| Item | Roadmap | Deliverable | State |
| --- | --- | --- | --- |
| 1 | Release 2 | Deprecation notices in both extensions | Verified locally |
| 2 | Release 3 | Python constraints across REST, MCP and clients | Verified locally |
| 3 | Release 3 | npm package-lock.json and compatible targets | Verified locally |
| 4 | Release 3 | pnpm-lock.yaml and yarn.lock | Verified locally |
| 5 | Release 4 | OSV advisories and fixes | Verified locally |
| 6 | Release 5 | Changelogs on demand | Verified locally |
| 7 | Release 6 | PHP and Composer | Verified locally |
| 8 | Release 7 | Rust and Cargo | API deployed, editor unpublished |
| 9 | Release 8 | Go Modules, Dockerfile and Docker Compose | API deployed, editor unpublished |
| 10 | Release 9 | .NET / NuGet and GitHub Actions | API deployed, editor unpublished |

## Publication status

Recorded 2026-12-17. This supersedes earlier notes on open publication and
deployment for these items only. Other unchecked items stay open.

- API `62ecb15` is published on EasyPanel. Smoke tests of health, npm, pip, pub and the three MCP tools are complete.
- VS Code `ab41be2` is in Git. Version 4.0.0 is not published.
- Chrome remains [deferred](#chrome-follow-up).
- Release 7 API `e840c83` is live on EasyPanel. VS Code `782a915` is in Git and remains unpublished.
- Release 8 API `68b7039` is committed, pushed and confirmed live on EasyPanel. Production smoke tests passed for REST health, Go, Docker, Compose, npm, pip, pub, Composer and Cargo, and for MCP Go, Docker and Compose. VS Code releases 8 and 9 were pushed in `02d5728`. Marketplace publication is paused.
- Release 9 API shipped in `890c6b3` via PR #2. REST and MCP passed production checks for NuGet, Actions and npm. The final suite passed 504 tests. VSIX 4.0.0 and Chrome ZIP 1.7.0 were built locally. Chrome passed 21 tests. Neither package was published.

## Unreleased changes and verification

### 1. Deprecation notices

- [x] VS Code shows notices in diagnostics, hover, Maintenance, CodeLens, the status bar and file analysis.
- [x] Chrome shows discontinued and deprecated packages even when current. Overlapping findings count once toward attention totals.
- [x] Distinguish latest-release notices from package-wide notices. Show suggested replacements without applying them.
- [x] Chrome now uses api.depman.cloud by default. The previous default migrates, while custom endpoints remain unchanged.
- [x] Verified 413 VS Code tests, typecheck and build, 5 Chrome tests, syntax checks and packaging. Public API samples included request and pedantic.
- [ ] Before publishing, test the VS Code extension interactively.

### 2. Python requirements

- [x] Baseline verified. The API already classifies full PEP 440 specifiers. VS Code separates non-editable constraints from safe updates.
- [x] REST and MCP manifest analysis expose validated pip clauses in `declaredRange` separately from `currentVersion`. Named direct references remain errors with a URL placeholder. Bare paths and URLs are skipped.
- [x] VS Code displays full constraints in hover, CodeLens tooltips and file analysis. Non-pin edits require manual review. Chrome uses declaredRange when available and does not infer urgency from a range boundary.
- [x] Client checks passed locally with 422 VS Code tests, typecheck and production build, plus 9 Chrome tests, syntax check and packaging. Tests include older API responses and exact pins with a known version gap.
- [x] A local REST-to-Chrome smoke test with mocked registries preserved requests>=2,<3,!=2.33.0, retained urgency for flask==1.0.0 and omitted the direct reference URL.
- [x] API lint, typecheck, 279 tests and production build passed. Coverage includes compatible releases, exclusions, compound ranges, exact pins and unsupported direct references.
- Compatibility note for release notes — arbitrary free text after `===` now reports an error. Invalid version text is no longer echoed as the display version. The new field is optional and applies to manifest analysis only.

### 3. npm lockfiles

- [x] Chrome fetches a root lockfile on the manifest branch and sends reduced direct dependency data. Missing evidence is unknown. Prerelease ordering, escaped notices and distinct attention totals are covered by tests.
- [x] Local integration with mocked npm data verified both client reductions through REST and Chrome rendering. For a locked deprecated 4.3.1, both returned 4.8.2 within range and 5.1.0 overall. The resolved URL stayed local.

- [x] Match direct dependencies to package-lock.json v1–3. v1 lacks root declarations, so only range compatibility can be checked.
- [x] Show declared range, locked version, latest compatible target and latest available version. Check locked deprecation against the 2,000 newest cached releases. Since stabilization step 4, compatible targets skip deprecated releases. A deprecated locked release with no newer non-deprecated release in range gets no target.
- [x] REST, MCP and VS Code checks passed with and without resolution evidence. API suite 297 tests, VS Code suite 468 tests. The editor reads adjacent npm locks only and never edits them.

### 4. pnpm and Yarn

- [x] REST and MCP accept pnpm formats 6 and 9 and Yarn Classic and Berry. Conflicts and missing matches stay unknown. Checked both real pnpm locks locally, matching 19/19 API and 13/13 VS Code dependencies. Yarn coverage uses fixtures.
- [x] VS Code selects the nearest unambiguous lock within its workspace, respects packageManager and sends reduced direct resolutions. Changes to lockfiles trigger reanalysis. CodeLens and the file panel include locked notices.
- [x] API lint, typecheck, 311 tests and build passed. VS Code typecheck, 483 tests and build passed. VS Code has no configured linter.
- [x] Watch the root manifest as well as lockfiles to refresh cached members after a packageManager change. Keep both copies of the lockfile parser in sync across repositories.

### 5. Known vulnerabilities

The first supported evidence is a locked npm release, including resolutions from pnpm and Yarn. OSV checks are opt-in. Other inputs remain unknown.

- [x] Batch OSV queries and cache details for 15 minutes. REST and MCP accept `checkVulnerabilities`. In VS Code this is a user-level preference, disabled by default.
- [x] Show matches, unknown exposure, lookup failures and successful checks separately. Include source links, severity, affected intervals and verified fixes when available. Check up to three candidates inside and three outside the declared range. No automatic fixes.
- [x] Local production build with public registries recorded four matches for a synthetic lodash 4.17.20 lock. Findings and available releases can change.

### 6. Changelogs

- [x] Added POST /api/package-changelog, MCP get_package_changelog and VS Code Review Changelog for npm, pip and pub. GitHub Releases and CHANGELOG.md supply notes. Registry history provides a fallback. Results flag incomplete coverage.
- [x] Local production build returned Zod 4.1.11 and 4.1.12 for the interval after 4.1.10 through 4.1.12.

### 7. PHP and Composer

- [x] Analyze direct require and require-dev packages through Packagist. Skip platform requirements and custom registries. Unsupported branch and stability constraints return errors.
- [x] Tested REST, MCP and VS Code parsing, editor locations, command generation and simple constraint edits. Complex constraints need manual review. Composer commands are suggestions. No composer.lock edits.
- [x] Local production build analyzed monolog/monolog and phpunit/phpunit against Packagist, ignoring the PHP runtime requirement.

### 8. Rust and Cargo (Release 7, verified locally)

- [x] Parse `Cargo.toml` normal, dev and build dependencies.
- [x] Query crates.io, handling yanked releases and semver requirements.
- [x] Expose Cargo analysis through REST and MCP.
- [x] Add VS Code UI and safe updates.
- [x] Resolve locked versions from `Cargo.lock`.
- [x] Add OSV advisories and changelogs for Cargo.
- [x] Validate across the API and VS Code extension (automated). API on Node.js 24.22.2: lint, typecheck, 419 tests and the build. VS Code: Biome and Oxlint (only the earlier `urlValidator.ts` warning), typecheck, 716 tests, the build and a local VSIX.
- [x] Smoke test REST and MCP on the local app with the public `http` crate. Real opt-in OSV query and changelog lookup succeeded.
- [ ] Test the VS Code extension interactively.
- [x] Show local reasons for skipped declarations and warn about confirmed yanked lockfile versions.
- [x] Deploy API `e840c83` and verify health, npm, pip, pub and the yanked serde 1.0.229 warning via REST and MCP.
- [ ] Publish the VS Code extension.

Known Cargo limitations:

- `[workspace.dependencies]` entries get no locked version from the root lockfile.
- Inherited `workspace = true` dependencies are not resolved and are reported as an unsupported source.
- Registry replacement in `.cargo/config.toml` is not read.

### 9. Go and Docker (Release 8, verified locally)

API `68b7039` is deployed. The VS Code changes are committed and unpublished.

- [x] Parse `go.mod`, Dockerfile and Docker Compose in the API.
- [x] Look up public Go modules on `proxy.golang.org` and tags on Docker Hub.
- [x] Recognize and edit `go.mod`, `Dockerfile` and Compose files in the VS Code extension.
- [x] Run lint, typecheck, tests and the build in both repositories. Verified on Node.js 24.22.2: API 443 tests and VS Code 732 tests, with lint, typecheck and build passing in both. One warning in the extension's `urlValidator.ts` predates this work.
- [x] Smoke test the extension's Go and Docker payloads against the API parsers, and look up tags on the real Docker Hub.
- [x] Check the public Go proxy with a synthetic manifest. The local parser read `github.com/gorilla/mux v1.7.0` and the proxy returned HTTP 200 with `v1.8.1` as the highest matching stable version at test time.
- [ ] Test the VS Code extension interactively.
- [x] Commit, push and deploy API `68b7039`. Production REST and MCP smoke tests passed (see [publication status](#publication-status)).
- [x] Push VS Code changes and build the 4.0.0 VSIX.
- [ ] Publish the VS Code extension (on hold).

OSV advisories and changelogs are not provided for these formats. Scope and
limits are listed in the [API documentation](README.md#go-and-docker).

### 10. NuGet and GitHub Actions (Release 9, verified locally)

The API is live. The editor is committed and unpublished.

- [x] Parse `PackageReference` entries in `.csproj` files and look up releases on NuGet.
- [x] Parse external `uses` references in `.github/workflows/*.yml` and `.github/workflows/*.yaml`, and look up action versions.
- [x] Expose both analyses through REST and MCP.
- [x] Add VS Code recognition and updates for both formats.
- [x] Review privacy: what leaves the editor, which names reach NuGet and GitHub, and how private references are handled.
- [x] Add tests and run lint, typecheck, tests and the build in both repositories. Verified on Node.js 24.22.2: API 489 tests and VS Code 745 tests, with lint, typecheck and build passing. One warning in the extension's `urlValidator.ts` predates this work.
- [x] Smoke test a local build with real services: REST and MCP lookup and analysis for `Newtonsoft.Json` and `actions/checkout`, cross-repository tests, opt-ins, and client-side blocking of unknown SDKs.
- [ ] Test the VS Code extension interactively.
- [x] Commit and deploy the API, then smoke test REST and MCP in production.
- [x] Push VS Code changes and build the 4.0.0 VSIX.
- [ ] Publish the VS Code extension (on hold).

Chrome support remains [deferred](#chrome-follow-up).

## Chrome follow-up

Items 1–3 have local implementations. Resume with validation before publication.
Items 4–7 still need implementation against the final API contracts.

- [ ] **1. Deprecation** — Review the api.depman.cloud host permission and endpoint migration. Test current and outdated packages on GitHub, including custom endpoints and overlapping notices.
- [ ] **2. Python** — Check compound constraints, exclusions and exact pins on GitHub with current and older API responses. Verify that long ranges remain readable.
- [ ] **3. npm** — Recheck the final API response against the existing root lockfile support. Test branch switches, missing, stale and oversized files, locked notices and compatible updates. Measure GitHub requests without a token. Decide how to handle nested manifests and workspace roots.
- [ ] **4. pnpm and Yarn** — Discover the appropriate lockfile on the same branch. Match importers and selectors, send only necessary direct dependency data and show unknown resolution for ambiguous matches.
- [ ] **5. OSV** — Display advisories, severity, source links and fixes. Distinguish confirmed matches, unknown exposure, failed lookups and successful checks without matches.
- [ ] **6. Changelogs** — Load notes on demand for the selected version interval. Show source links, missing releases and fallback states.
- [ ] **7. Composer** — Detect composer.json, display require and require-dev findings with Packagist links and distinguish PHP and extension requirements.
- [ ] **Release** — Review privacy disclosures and permissions, run regression tests, package the extension and verify the packaged build on GitHub before publishing.

## Release preparation

- [x] Reviewed REST discovery and response snapshot changes. API lint, TypeScript, 339 tests and production build passed. VS Code TypeScript, 517 tests and production build passed. The extension has no configured lint command beyond a placeholder.
- [ ] Exercise the installed VS Code extension interactively, including workspace refresh, Security, changelog navigation and Composer edits. No Composer process was run.
- [ ] Publish API support before enabling new clients. Verify all three MCP tools with a clean client against the deployed endpoint. Local checks do not establish deployment.

- [ ] Review client and server compatibility, remaining limitations and release notes per repository.
- [ ] Record versions, commits, publication dates and post-release checks when available.

## Pre-deploy stabilization

Work through these in order. Steps 1 to 8 and the extension of the Safe Update
0.x rule to Dart are complete locally. Check a step only after it is implemented
and verified locally. Publication, deployment and interactive testing remain
open. Chrome remains [deferred](#chrome-follow-up).

The checks, test counts and builds recorded above are earlier results. They
predate these fixes and do not verify any step here. Verification is recorded
per completed step.

- [x] **1. GitHub credentials** (done locally) — Keep GitHub credentials out of analysis requests. Restrict the endpoint setting to user scope and require HTTPS for remote endpoints. Verified locally with 580 VS Code tests, `tsc` and the build. Not tested interactively in VS Code.
- [x] **2. Python constraints** (done locally) — Preserve constraints when handling pyproject and environment files. Avoid unsafe edits. Verified locally with 619 VS Code tests, `tsc` and the build. Not tested interactively in VS Code.
- [x] **3. Version semantics** (done locally) — Correct 0.x semantics for npm and Composer and Composer tilde ranges. Invalidate a stale plan when the section changes. Cover Dart ranges and names such as `path`. Verified locally for npm, Composer and pubspec with 640 VS Code tests, `tsc` and the build. Not tested interactively in VS Code.
- [x] **Safe Update 0.x for Dart** (done locally) — Extend the Safe Update 0.x rule to Dart. Tracked separately from step 3 and not covered by its verification. Verified locally on Node.js 26 with 660 VS Code tests, `tsc` and the build. Not tested interactively in VS Code.
- [x] **4. Lockfiles** (done locally) — Handle peer and dev dependencies, deprecated recommendations, Yarn workspace membership, pnpm patches and concurrent refreshes. API verified locally on Node.js 24 with lint, typecheck, 351 tests and the build. VS Code verified locally on Node.js 26 with 660 tests, `tsc` and the build. Not tested interactively in VS Code.
- [x] **5. OSV** (done locally) — Handle responses from the older API that carry no OSV data, pagination and truncation, global load, CVSS and tolerance of new fields. API verified locally on Node.js 24 with lint, typecheck, 358 tests and the build. VS Code verified locally on Node.js 26 with 679 tests, `tsc` and the build. Not tested interactively in VS Code.
- [x] **6. Changelogs** (done locally) — Handle large npm changelogs, a shared GitHub request budget and caching of failures. Verified locally on Node.js 24 with lint, typecheck, 365 tests and the build.
- [x] **7. Sonnet verification** (done locally) — Run regression tests, update documentation and run the checks on Node.js 24. Verified on Node.js 24.22.2: API lint, typecheck, 365 tests and the build; VS Code 679 tests, typecheck and build (lint is a placeholder). `git diff --check` passed in both repositories and documentation is updated. No CI run or deployment. Not tested interactively in VS Code.
- [x] **8. Astra final review** (done) — Perform the final review and give a verdict on deployment readiness. Verdict: no local blockers identified. The API is a candidate for a controlled deployment first, followed by an EasyPanel check and REST and MCP smoke tests. VS Code publication still needs a new version (3.3.0 already has a release commit), an interactive test of the installed extension and integrated validation against the API.

### Known OSV limitations

Found in review. Not fixed in code.

- The OSV request queue is shared by every analysis in a server process, with no per-client fairness. One busy client can make another client's checks fail.
- A missing advisory detail also sets `security.incomplete`. VS Code then shows the advisory count as `N+`, even when the list of advisory IDs is complete.
- An advisory record with an `affected` entry that has no `package`, such as a Git-only entry, fails detail validation. The whole detail is dropped, leaving only the ID and link and marking the check incomplete.
