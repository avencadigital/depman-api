# Working on Dep-Man API

This repository serves dependency analysis through REST and MCP. The VS Code and Chrome extensions are separate clients. Keep changes scoped to this repository unless the task includes client work. Call out any follow-up needed in those clients.

Read the relevant files before editing. Use the [glossary](GLOSSARY.md) for domain terms and the [README](README.md) for public behavior. Check the implementation and tests when planning documents describe an earlier state.

## Development workflow

- Use Node.js 24 and pnpm 10, matching [CI](.github/workflows/ci.yml). Install with `pnpm install --frozen-lockfile` and start the local server with `pnpm dev`.
- Write TypeScript with tabs, double quotes, and type-only imports where applicable. Follow [Biome](biome.json) and avoid explicit `any`. Write code, comments, and identifiers in English.
- Run focused tests while editing, for example `pnpm test test/parsers.test.ts test/version-utils.test.ts`. Before finishing, run `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build`. Report any failed or skipped checks.
- Biome excludes Markdown. For documentation edits, check local links and validate examples against the current contract.

## Where changes belong

| Area | Responsibility |
| --- | --- |
| `app/api/[...route]/route.ts` | Forward requests from Next.js to Hono. |
| `lib/app.ts`, `lib/mcp/server.ts` | Handle transport validation, HTTP responses, MCP schemas, and tool results. |
| `lib/analysis-service.ts` | Validate domain inputs and return typed outcomes from `analyzeManifest` and `lookupPackage`. |
| `lib/parsers.ts`, `lib/version-utils.ts` | Extract requirements as written, then interpret them for display, status, and version differences. |
| `lib/package-services.ts` | Fetch and normalize registry data through the shared cache, concurrency limit, and retry logic. |
| `lib/types.ts`, `lib/constants.ts` | Define shared schemas, types, registry mappings, validation rules, and limits. |

Implement new analysis behavior once in the shared service or its domain modules. Both transports should consume the same outcome. Keep editor actions, local file discovery, and package installation in the clients.

## Compatibility and tests

- Review [REST contract tests](test/rest-contract.test.ts) before changing status codes, headers, response fields, or error semantics. Inspect snapshot diffs and explain each intentional client-visible change. Never regenerate snapshots just to clear a failure.
- Keep MCP input and output schemas consistent with actual tool results. Exercise changes through [MCP integration tests](test/mcp.test.ts). Preserve the distinction between filtered package lists and full summary counts.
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
- Build requests from configured registry origins and validated package names. Do not fetch arbitrary URLs supplied in a manifest or execute package scripts.
- Avoid logging raw manifests, authorization headers, tokens, or private registry credentials. Use synthetic test data. Preserve request cancellation and bounded retries when adding upstream calls.

## Documentation maintenance

Update [README.md](README.md) when supported formats, public behavior, setup, or commands change. Keep proposed features in [ROADMAP.md](ROADMAP.md), technical follow-ups in [TODO.md](TODO.md), and MCP design decisions in [docs/MCP_PLAN.md](docs/MCP_PLAN.md). Update this file when the workflow or module boundaries change.
