# Working on Dep-Man API

This repository serves dependency analysis through REST and MCP. The VS Code and Chrome extensions are separate clients. Keep changes scoped to this repository unless the task includes client work. Call out any follow-up needed in those clients.

Read the relevant files before editing. Use the [glossary](GLOSSARY.md) for domain terms and the [README](README.md) for public behavior. Check the implementation and tests when planning documents describe an earlier state.

## Development workflow

- Match [CI](.github/workflows/ci.yml) with [Node.js 24](.node-version) and pnpm 10. The PEP 440 library requires at least Node.js 24.10.0. Install with `pnpm install --frozen-lockfile` and start the local server with `pnpm dev`.
- Write TypeScript with tabs, double quotes, and type-only imports where applicable. Follow [Biome](biome.json) and avoid explicit `any`. Write code, comments, and identifiers in English.
- Run focused tests while editing, for example `pnpm test test/parsers.test.ts test/version-utils.test.ts`. Before finishing, run `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build`. Report any failed or skipped checks.
- Biome excludes Markdown. For documentation edits, check local links and validate examples against the current contract.

## Where changes belong

| Area | Responsibility |
| --- | --- |
| `app/api/[...route]/route.ts` | Forward requests from Next.js to Hono. Forward DELETE only for `/api/mcp` and return 405 elsewhere. |
| `lib/app.ts`, `lib/mcp/server.ts` | Handle transport validation, HTTP responses, MCP schemas, and tool results. |
| `lib/analysis-service.ts` | Validate domain inputs and return typed outcomes from `analyzeManifest` and `lookupPackage`. |
| `lib/parsers.ts`, `lib/version-utils.ts` | Extract requirements as written, then interpret them for display, status, and version differences. |
| `lib/npm-lockfile.ts` | Match direct npm dependencies to package-lock.json entries and compare locked versions with fetched releases. |
| `lib/alternative-lockfiles.ts` | Match direct npm-ecosystem dependencies to locked versions from pnpm-lock.yaml (formats 6 and 9) and yarn.lock (classic and Berry). |
| `lib/osv.ts` | Check locked npm versions and candidate fixes when the caller opts in. |
| `lib/changelog.ts` | Fetch and cache release notes on demand and report incomplete version intervals. |
| `lib/package-services.ts` | Fetch and normalize registry data, bound concurrency, and share in-flight lookups by normalized key. |
| `lib/cache-service.ts`, `lib/retry-util.ts` | Manage cache keys and expiration, and decide which failures to retry with backoff. |
| `lib/rate-limiter.ts` | Derive client keys and maintain separate REST and MCP request limits. |
| `lib/types.ts`, `lib/constants.ts` | Define shared schemas, types, registry mappings, validation rules, and limits. |

Implement new analysis behavior once in the shared service or its domain modules. Both transports should consume the same outcome. Keep editor actions, local file discovery, and package installation in the clients.

## Compatibility and tests

- Review [REST contract tests](test/rest-contract.test.ts) before changing status codes, headers, response fields, or error semantics. Inspect snapshot diffs and explain each intentional client-visible change. Never regenerate snapshots just to clear a failure.
- Keep MCP input and output schemas consistent with actual tool results. Exercise changes through [MCP integration tests](test/mcp.test.ts). With `onlyOutdated: true`, keep both outdated and error entries in `packages` and count all packages in `summary`.
- Evaluate the full pip specifier for status. The display version in `currentVersion` can omit later clauses. Count named direct references as errors with `currentVersion: "url"` without fetching or returning the URL.
- For [registry changes](test/registry.test.ts), preserve input order and independent cancellation. Abort a shared fetch only when its last caller leaves. Never cache cancellations. Test cache lifetime separately from retry eligibility.
- Cover behavior changes with regression tests. Use [registry fixtures](test/fixtures/registry.ts) and [test helpers](test/helpers.ts) for deterministic offline tests. Distinguish missing packages, transient failures, and successful lookups.
- Keep declared requirements, locked versions, and locally verified installations distinct. A manifest alone cannot establish the installed version. Version differences alone cannot establish vulnerability exposure.

## Adding an ecosystem

1. Define the canonical package manager, public aliases, file extensions, valid names, length limits, and registry URLs. Update shared schemas and types.
2. Add parsing and format detection. Test explicit filenames, detection without a filename, malformed input, and ambiguous files that resemble existing formats.
3. Implement ecosystem-specific version rules in `lib/version-utils.ts`. Test pinned, ranged, and unpinned requirements as supported by the ecosystem.
4. Add a registry mapper and fixtures. Verify both single-package and manifest analysis, including missing packages and registry errors.
5. Update REST discovery, MCP tool descriptions and schemas, and the README coverage table. Test both transports and record any remaining extension work, including file recognition, diagnostics, and update commands.

## Security and privacy

- Treat manifests, filenames, registry responses, and package metadata as untrusted input. Keep body limits, package-count limits, name validation, and rate limiting in place.
- Check MCP Host and any supplied Origin against `MCP_ALLOWED_ORIGINS` before preflight or dispatch. Allow clients to omit Origin. Keep REST CORS separate.
- Trust `CLIENT_IP_HEADER` only when a trusted proxy overwrites it with one IP address. Preserve the [shared fallback bucket](test/rate-limiter.test.ts) per transport for missing or invalid values.
- Build requests from configured registry origins and validated package names. Do not fetch arbitrary URLs supplied in a manifest or execute package scripts.
- Avoid logging raw manifests, authorization headers, tokens, or private registry credentials. Use synthetic test data. Preserve request cancellation and bounded retries when adding upstream calls.

## Documentation maintenance

Update [README.md](README.md) when supported formats, public behavior, setup, or commands change. Keep proposed features in [ROADMAP.md](ROADMAP.md), technical follow-ups in [TODO.md](TODO.md), and MCP design decisions in [docs/MCP_PLAN.md](docs/MCP_PLAN.md). Update this file when the workflow or module boundaries change.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
