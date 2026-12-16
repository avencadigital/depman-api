<h1 align="center">Dep-Man API • All-in-One Dependency Manager</h1>

<p align="center">
  Analyze dependency manifests through REST or MCP and check for outdated packages across multiple ecosystems.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/python-3670A0?style=for-the-badge&logo=python&logoColor=ffdd54" alt="Python" />
  <img src="https://img.shields.io/badge/node.js-6DA55F?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/typescript-%23007ACC.svg?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Flutter-%2302569B.svg?style=for-the-badge&logo=Flutter&logoColor=white" alt="Flutter" />
  <img src="https://img.shields.io/badge/dart-%230175C2.svg?style=for-the-badge&logo=dart&logoColor=white" alt="Dart" />
</p>

<p align="center">
  Built with:
</p>

<p align="center">
  <a href="https://nextjs.org"><img src="https://img.shields.io/badge/Next.js-000000?style=for-the-badge&logo=nextdotjs&logoColor=white" alt="Next.js" /></a>
  <a href="https://hono.dev"><img src="https://img.shields.io/badge/Hono-E36002?style=for-the-badge&logo=hono&logoColor=white" alt="Hono" /></a>
</p>

<hr />

<h2 align="center">VS Code Extension</h2>

<p align="center">
  Analyze and update package dependencies directly in Visual Studio Code.<br>
  Real-time dependency health monitoring with inline indicators, hover details, and one-click updates.
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=AvencaDigital.dep-man-vscode">
    <img src="https://img.shields.io/badge/vscode-marketplace-blue?style=for-the-badge" alt="Visual Studio Marketplace" />
  </a>
  <a href="https://open-vsx.org/extension/AvencaDigital/dep-man-vscode">
    <img src="https://img.shields.io/badge/open_vsx-marketplace-purple?style=for-the-badge" alt="Open VSX Registry" />
  </a>
</p>

## Features

Dep-Man checks the dependencies declared in a project manifest against the latest releases on npm, PyPI, and pub.dev. Use the REST API to integrate these checks into an application or the [MCP server](#mcp-server) to run them from an AI agent.

- Analyze a manifest in one request or look up a single package.
- See which requirements allow the latest release and get a summary of outdated packages and lookup errors.
- Inspect version differences and available registry metadata, including repository links, licenses, and deprecation notices from npm and pub.dev.

## Related products

The [Dep-Man](https://depman.cloud/) VS Code and Chrome extensions consume the REST API. The MCP server exposes the same analysis through two read-only tools. This repository contains the API and MCP server. Each extension handles its own file discovery and user interface.

## Supported Ecosystems

| Ecosystem | File | Registry |
|-----------|------|----------|
| npm / yarn / pnpm | `package.json` | [npmjs.com](https://www.npmjs.com/) |
| pip | `requirements.txt` | [pypi.org](https://pypi.org/) |
| Dart / Flutter | `pubspec.yaml` | [pub.dev](https://pub.dev/) |

These are the formats the API and MCP server accept directly. The VS Code extension also handles Python projects using `pyproject.toml` and Conda environment files.

## Quick start

Run this example in a POSIX shell to check a single dependency. The example sends a small manifest to the hosted API at `https://api.depman.cloud/api`.

```bash
curl -sS https://api.depman.cloud/api/analyze-packages \
  -H 'Content-Type: application/json' \
  --data '{"fileName":"package.json","content":"{\"dependencies\":{\"react\":\"~18.2.0\"}}"}'
```

Read `summary` for the totals and `packages` for individual results. The service receives the manifest text and queries public registries by package name. Remove credentials and sensitive internal names before sending data to a hosted endpoint.

## REST API reference

### `GET /api/health`

Health check.

### `GET /api/analyze-packages`

Returns API documentation and available endpoints. The version follows `package.json` and the endpoint list includes `POST /api/mcp`.

### `POST /api/analyze-packages`

Analyze a dependency file for outdated packages.

**Request body** (`application/json`)

```json
{
  "content": "{\"dependencies\":{\"react\":\"~18.2.0\"}}",
  "fileName": "package.json"
}
```

- `content` (required) — raw content of the dependency file.
- `fileName` (optional) — helps detect the package manager. If omitted, the API auto-detects the format.

**Example response** using registry fixtures from the [REST contract tests](test/rest-contract.test.ts). Live versions and metadata will vary.

```json
{
  "packages": [
    {
      "name": "react",
      "currentVersion": "~18.2.0",
      "latestVersion": "19.3.0",
      "status": "outdated",
      "packageManager": "npm",
      "description": "React is a JavaScript library for building user interfaces.",
      "homepage": "https://github.com/facebook/react",
      "versionDiff": {
        "majorsBehind": 1,
        "minorsBehind": 0,
        "patchesBehind": 0,
        "hasBreakingChanges": true,
        "urgency": "medium"
      },
      "metadata": {
        "license": "MIT",
        "repository": "https://github.com/facebook/react",
        "lastPublished": "2026-08-10T12:00:00.000Z"
      }
    }
  ],
  "summary": {
    "total": 1,
    "upToDate": 0,
    "outdated": 1,
    "errors": 0,
    "deprecated": 0
  }
}
```

**Interpreting results**

- `currentVersion` comes from the manifest. The service does not inspect installed packages or lockfiles. For npm, a range that includes the latest release can be `up-to-date` even if an older version is installed.
- For pip, `currentVersion` shows the first clause's version (or `latest` if unpinned). The status uses the entire PEP 440 specifier. For example, `flask>=2,<3` excludes 3.2.0. An `outdated` result means that the latest release falls outside the requirement. Review the full constraint before editing it. Replacing only the first version can produce an impossible range.
- Named pip references such as `demo @ https://example.org/demo.whl` count toward the total and return `currentVersion: "url"` and `status: "error"`. The service neither fetches nor returns the URL. Environment markers are stripped and duplicate names use the last declaration.
- `versionDiff` estimates upgrade size and urgency from version numbers. It cannot confirm a breaking change or identify a security vulnerability.
- `metadata.deprecated` holds the maintainer's message, or `true` when the registry gives none. `metadata.deprecationScope` says where the notice applies: `latest` (npm, the latest release) or `package` (a discontinued pub.dev package, or an npm notice found only on the package record). `metadata.replacedBy` names the suggested replacement when the registry provides one. Deprecation is independent of `status`: an up-to-date package can be deprecated, and `summary.deprecated` counts these packages separately. PyPI does not publish package-level deprecation.
- Check `summary.errors` even on HTTP 200. Individual registry lookups can fail while other packages return valid results.

### `GET /api/package/:registry/:name`

Look up a single package.

**Path parameters:**

- `registry` — one of `npm`, `pip`, `pypi`, `pub`, `dart`, `flutter`
- `name` — package name

**Query parameters:**

- `current` (optional) — current version to compare against latest

**Examples:**

```
GET /api/package/npm/hono
GET /api/package/pip/requests?current=2.28.0
GET /api/package/pub/provider?current=6.0.0
```

### Limits and errors

- A REST analysis accepts up to 500 packages and a 5 MiB request body, including the JSON wrapper. Invalid manifests and excess package counts return HTTP 400. Oversized bodies return HTTP 413.
- Each server instance allows 30 REST requests and 120 MCP requests per minute per client IP, tracked separately. On HTTP 429, wait for the interval in `Retry-After`.

## MCP Server

The [MCP](https://modelcontextprotocol.io) endpoint is `/api/mcp` (stateless Streamable HTTP, no authentication). The server supports the 2026-07-28 protocol and 2025-era clients. The examples below use the hosted URL. For local development, substitute `http://localhost:3000/api/mcp`.

| Tool | Arguments | Description |
|------|-----------|-------------|
| `analyze_dependencies` | `content`, `fileName?`, `onlyOutdated?` | Same analysis as `POST /api/analyze-packages`. With `onlyOutdated: true`, results retain outdated packages, deprecated packages, and errors. The summary counts all packages. |
| `get_package_info` | `registry`, `name`, `currentVersion?` | Same result as `GET /api/package/:registry/:name` |

Both tools are read-only and return `structuredContent` with a declared output schema on success. Treat registry text and links as untrusted data. MCP validates the Host and any supplied Origin before dispatch. Server-to-server clients may omit Origin. REST retains its existing CORS policy.

**Codex:**

```bash
codex mcp add depman --url https://api.depman.cloud/api/mcp
```

**Claude Code:**

```bash
claude mcp add --transport http depman https://api.depman.cloud/api/mcp
```

See [`docs/MCP_PLAN.md`](docs/MCP_PLAN.md) for the design and roadmap (ChatGPT, plugins, auth).

## Local development

Use Node.js 24 (at least 24.10.0 for the PEP 440 library) and pnpm 10 to match [CI](.github/workflows/ci.yml).

```bash
pnpm install --frozen-lockfile
pnpm dev
```

Check [local health](http://localhost:3000/api/health) or run the quick start against `http://localhost:3000/api`.

**Environment variables:**

| Variable | Default | Description |
|----------|---------|-------------|
| `CLIENT_IP_HEADER` | _(unset)_ | Single IP header overwritten by a trusted reverse proxy. Unset, missing, invalid or multi-address values share one conservative bucket per transport. |
| `MCP_ALLOWED_ORIGINS` | `https://api.depman.cloud` in production | Comma-separated HTTP(S) origins. Hostnames allow MCP requests and exact origins allow browser requests. Development accepts localhost and loopback on port 3000, plus http://localhost. |

Before rollout, confirm that only the trusted proxy can reach the service and that it replaces the configured IP header. Verify separate limits for two clients. Without this setup, all clients can share the 30 REST or 120 MCP requests per minute. Set the public MCP origin explicitly for alternate domains and local production builds.

## Testing

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Vitest uses offline registry fixtures. Run `pnpm test:watch` while developing. [REST contract snapshots](test/rest-contract.test.ts) capture the responses the extensions rely on. [MCP integration tests](test/mcp.test.ts) exercise the tools through client connections.

## Architecture

Next.js forwards requests to Hono. The REST handlers and MCP tools call the same analysis service, which validates input, parses manifests, looks up releases, and compares versions. See the [glossary](GLOSSARY.md) for domain terminology.

```
app/
  api/[...route]/route.ts   # Next.js entry point, delegates to lib/app.ts
  page.tsx                   # Minimal landing page
lib/
  app.ts                     # Hono app: REST routes, MCP endpoint, middleware
  analysis-service.ts        # Analysis/lookup logic shared by REST and MCP
  mcp/server.ts              # MCP server and tool definitions
  cache-service.ts           # In-memory cache with TTL and size limits
  constants.ts               # Registry URLs, validation rules, limits
  package-services.ts        # Registry fetchers (npm, PyPI, pub.dev)
  parsers.ts                 # File format detection and parsing
  retry-util.ts              # Retry with exponential backoff and jitter
  rate-limiter.ts            # Per-instance client request limits
  types.ts                   # Shared Zod schemas and TypeScript types
  version-utils.ts           # Semver and PEP 440 comparison and version differences
test/                        # Vitest tests, registry fixtures, snapshots
```

Registry lookups share ten slots per process. Each analysis submits at most ten lookups at a time. Concurrent lookups of the same normalized package share the first caller's retry and timeout settings. Each caller can cancel independently. The last cancellation stops the shared request.

The in-memory cache holds up to 500 entries. Successful lookups expire after five minutes, missing packages and permanent failures after two minutes, and transient failures after 30 seconds. All 5xx responses use the short lifetime. Immediate HTTP retries with backoff are limited to 408, 429, 500, 502, 503 and 504.

## Tech Stack

- **Runtime:** Next.js 16 (App Router)
- **Routing:** Hono
- **Language:** TypeScript 7
- **Package Manager:** pnpm
- **Parsing:** semver, js-yaml
- **MCP:** `@modelcontextprotocol/server` (SDK v2), Zod
- **Tests:** Vitest

## Roadmap

See the [product roadmap](ROADMAP.md) for proposed releases, dependency health features, and new ecosystems. The [engineering backlog](TODO.md) tracks implementation issues and open decisions.

## Contributing

Contributions are welcome. To get started:

1. Fork the repository.
2. Create a feature branch: `git checkout -b feat/my-feature`
3. Make your changes and commit: `git commit -m "feat: add my feature"`
4. Push to your fork: `git push origin feat/my-feature`
5. Open a Pull Request.

Keep each PR focused, include regression tests for behavior changes, and run the [checks](#testing). Describe any effect on REST clients or MCP tools. See [AGENTS.md](AGENTS.md) for repository conventions and the ecosystem checklist.

## License

MIT — [Avenca Digital](https://github.com/avencadigital)

<p align="center">
  <a href="https://buymeacoffee.com/avenca.digital" target="_blank">
    <img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" style="height: 50px !important;width: 200px !important;">
  </a>
</p>
