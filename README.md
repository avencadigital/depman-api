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

Dep-Man checks the dependencies declared in a project manifest against the latest releases on npm, PyPI, pub.dev, Packagist, crates.io, the Go module proxy and Docker Hub. Release 9 adds NuGet.org and public GitHub Actions tags; it is [live](#nuget-and-github-actions). Use the REST API to integrate these checks into an application or the [MCP server](#mcp-server) to run them from an AI agent.

- Analyze a manifest in one request or look up a single package.
- See which requirements allow the latest release and get a summary of outdated packages and lookup errors.
- Inspect version differences and available registry metadata, including repository links, licenses, and deprecation notices from npm and pub.dev.

## Related products

The [Dep-Man](https://depman.cloud/) VS Code and Chrome extensions consume the REST API. The MCP server exposes three read-only tools. Each extension handles its own file discovery and user interface.

## Supported Ecosystems

| Ecosystem | File | Registry |
|-----------|------|----------|
| npm / yarn / pnpm | `package.json` | [npmjs.com](https://www.npmjs.com/) |
| pip | `requirements.txt` | [pypi.org](https://pypi.org/) |
| Dart / Flutter | `pubspec.yaml` | [pub.dev](https://pub.dev/) |
| PHP / Composer | `composer.json` | [Packagist](https://packagist.org/) |
| Rust / Cargo | `Cargo.toml` | [crates.io](https://crates.io/) |
| Go | `go.mod` | [Go module proxy](https://proxy.golang.org/) |
| Docker | `Dockerfile`, Docker Compose | [Docker Hub](https://hub.docker.com/) |
| .NET / NuGet | `.csproj` | [NuGet.org](https://www.nuget.org/) |
| GitHub Actions | `.github/workflows/*.yml`, `*.yaml` | Public [GitHub](https://github.com/) repository tags |

Go and Docker support (Release 8) is deployed to `api.depman.cloud`; see [Go and Docker](#go-and-docker). NuGet and GitHub Actions support (Release 9) is deployed; see [NuGet and GitHub Actions](#nuget-and-github-actions).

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
- `fileName` (optional) — helps detect the package manager. If omitted, the API auto-detects the format, except GitHub Actions workflows, which need their repository-relative path (`.github/workflows/NAME.yml` or `.yaml`).
- `lockfile` (optional, npm ecosystem and Cargo) — `{ "fileName": "...", "content": "...", "importer": "..." }`, where `fileName` is `package-lock.json` (`lockfileVersion` 1, 2 and 3), `pnpm-lock.yaml` (lockfile format 6 and 9), `yarn.lock` (classic and Berry) or `Cargo.lock` (see [Rust projects](#rust-projects)). `importer` is an optional string that selects the pnpm workspace project and defaults to `"."` (ignored for the others). Any other shape returns HTTP 400 `Invalid lockfile`; content that is not a usable lockfile is ignored. The 5 MiB body limit covers the manifest and the lockfile together. For `package-lock.json`, clients can send a reduced lockfile with only `lockfileVersion`, the declarations in `packages[""]` (`dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies`), the `name`, `version` and `link` fields of each `packages["node_modules/<name>"]`, and for v1 `dependencies[name].version`. The service never reads `resolved` or fetches anything named in the lockfile.

```json
{
  "content": "{\"dependencies\":{\"react\":\"^19.0.0\"}}",
  "fileName": "package.json",
  "lockfile": {
    "fileName": "package-lock.json",
    "content": "{\"lockfileVersion\":3,\"packages\":{\"\":{\"dependencies\":{\"react\":\"^19.0.0\"}},\"node_modules/react\":{\"version\":\"19.1.0\"}}}"
  }
}
```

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

**Optional vulnerability checks**

Set `checkVulnerabilities: true` in REST or MCP manifest analysis to send direct npm or crates.io package names and locked versions to [OSV](https://osv.dev/). Cargo checks need a usable `Cargo.lock` resolution. Fix verification can also send candidate versions. This is off by default. Each `security.status` distinguishes `affected`, `clear` (no matches at lookup time), `unknown` (no supported resolution) and `error` (lookup failed or incomplete, with no matches). The response includes `summary.vulnerable` and advisory links. Affected intervals and fixes depend on available details. `severity` is the advisory's database label or, without one, its first OSV severity score as published (normally a CVSS vector). The API does not calculate scores.

`security.incomplete: true` means some data or fix checks are missing: OSV returned more pages (only the first is read), a package matched more than 50 advisories, advisory details were not loaded (one analysis loads at most 200), or a lookup or fix check failed or ran past the 10-second deadline, which includes queue time. A package with matches stays `affected`. One without matches and with incomplete data is `error`, never `clear`.

The service checks up to three candidate releases within the range and three outside it, skipping prereleases and deprecated releases. A verified `recommendedFix` can require a manifest edit, indicated by `requiresManifestChange`. An absent recommendation does not rule out other fixes.

**PHP projects**

Only direct vendor/package declarations from `require` and `require-dev` are analyzed. Platform requirements, custom repositories, scripts and composer.lock are outside this check. Packagist supplies stable versions. Supported constraints include numeric pins, wildcards, caret, tilde, comparisons, exclusions, intersections and alternatives. Unsupported forms such as development branches or stability flags return an error. The result does not establish compatibility with the runtime or transitive constraints.

<a id="rust-projects"></a>
**Rust projects**

`Cargo.toml` is read from `dependencies`, `dev-dependencies`, `build-dependencies`, their `[target.*]` forms and `[workspace.dependencies]`. Each declaration is a separate entry, with `dependencyKind` (`normal`, `dev`, `build` or `workspace`), plus `alias` (a renamed `package`) and `target` when they apply. Spell crate names as published.

- **Requirements**: caret (also the default for a bare version), tilde, exact, comparisons, wildcards and comma-separated clauses follow Cargo's rules. A prerelease matches only when a clause names a prerelease of the same `major.minor.patch`; `latestVersion` is then that prerelease if it is newer than the latest stable release.
- **Unsupported entries**: `git`, `path`, `workspace = true`, `registry-index`, registries other than `crates-io`, and crates overridden by `[replace]` or a crates.io `[patch]` in the same manifest return `status: "error"` without a registry lookup. Invalid names, unsupported requirements and crates with no eligible release are errors too. Overrides from `.cargo/config.toml` or another manifest are not seen.
- **Yanked releases**: they are never offered as `latestVersion` or `latestWithinRange`. REST and MCP return `lockedYanked: true` only when the direct lock is unambiguous and crates.io confirms withdrawal. The warning survives `onlyOutdated` and is independent of deprecation and OSV. crates.io has no deprecation notices.
- **Results**: `declaredRange` holds the requirement, and `versionDiff` is not returned. Manifest analysis reads the sparse index, so it returns no description, homepage or license; single package lookup does.
- **Cargo.lock**: lockfile versions 1 to 4 are read. The manifest needs a `[package]` name that matches exactly one local lock entry. Only its direct edges count, and only an unambiguous crates.io resolution that satisfies the requirement sets `lockedVersion`. `latestWithinRange` is then the newest non-yanked release that satisfies the requirement and is not below it. `[workspace.dependencies]` entries never get one.
- **Privacy**: REST and MCP callers send whatever they put in `content`, so strip private data first. The API does not fetch git, path or registry URLs found in a manifest.

<a id="go-and-docker"></a>
**Go and Docker projects** (Release 8)

- **Files**: `go.mod`; `Dockerfile`, `Dockerfile.*` and `*.dockerfile`; `compose.yaml` and `docker-compose.yml`, including `.yml`/`.yaml` variants such as `compose.override.yaml`.
- **Go scope**: `require` entries from a list of public hosts (for example `github.com`, `gitlab.com`, `golang.org`, `k8s.io`). Other hosts, and modules matching the server's `GOPRIVATE` or `GONOPROXY`, return an error without a lookup. Your local Go settings are not known to the API.
- **Go limits**: only tagged releases on the same module path are compared, and prereleases are not offered. Pseudo-versions, `+incompatible` versions and replaced modules return an error. Excluded and replaced versions are not offered as targets. `retract` directives are not checked. `indirect: true` marks indirect requirements.
- **Docker scope**: `FROM` references and Compose `image` values on Docker Hub, official or `namespace/repository`, with the stage or service name in `alias`. Digests, variables, `scratch`, other registries and Compose services with `build` are left out.
- **Tag variants**: tags are compared only when they have the same `v` prefix, number of numeric parts and suffix. `1.25-alpine` is not compared with `1.25.1-alpine`, `1.25-bookworm` or `1.25-alpine3.20`. Untagged images, `latest`, named tags, prerelease-style suffixes and numbers with leading zeros (`22.04`) return an error.
- **Tag coverage**: at most 300 tags per repository are read (3 pages of 100, in the order Docker Hub returns them). A newer matching tag outside those pages is missed, so `up-to-date` covers only the tags read. Tags are cached for 5 minutes. A lookup can fail on an 8-second timeout, a page over 1 MiB or a full queue.
- **Not provided**: OSV advisories, changelogs and lockfile resolution. Image digests are not checked.
- **Privacy**: REST and MCP callers send the whole file to the API. Dockerfiles and Compose files can hold secrets, so remove them first. Eligible Go module paths go to `proxy.golang.org` and image repository names to `hub.docker.com`, without credentials. A private Docker Hub repository name is sent there too.

<a id="nuget-and-github-actions"></a>
**NuGet and GitHub Actions** (Release 9)

Both work through REST and MCP on a server built from this code, such as a local one. The hosted API does not support them yet.

- **NuGet files**: a file name ending in `.csproj`, or no `fileName` and XML content with a `<Project>` element. Only literal `PackageReference` entries with a `Version` attribute or child element are read.
- **NuGet versions**: a bare version such as `1.0` is an inclusive minimum, equivalent to `[1.0,)`. An exact pin such as `[1.2.3]` is outdated when the latest release is newer and returns an error when the latest release is older. Intervals such as `[1.0,2.0)` are also supported. Floating versions (`1.*`) and properties (`$(Version)`) are not supported. Prereleases are considered only when the requirement itself names one. Only versions listed on NuGet.org are compared.
- **Manual review**: conditions, `Update`/`Remove`, `VersionOverride`, `Exclude`, duplicated IDs, imports, unrecognized SDKs, restore source settings and Central Package Management return errors instead of a lookup. `NuGet.config`, `Directory.*` files and MSBuild are not evaluated.
- **Actions scope**: `uses` on job steps with numeric tags (`v4`, `v4.1`, `1.2.3`). Workflows must sit directly under `.github/workflows/` and can have spaces and Unicode in their filenames. SHAs, branches, `./` and `docker://` references and reusable workflow jobs are left out. A workflow that uses YAML aliases is rejected.
- **Action tags**: when a current tag is supplied, comparisons use tags with the same prefix and number of numeric parts. A current tag missing from the fetched tags returns an error. With the current tag omitted or empty, a lookup selects the highest three-part numeric tag available, then falls back to two-part or one-part tags when needed.
- **Limits**: at most 300 tags per repository (3 pages of 100, 256 KiB each), an 8-second timeout, and 4 concurrent lookups with a bounded queue. The cache holds up to 128 repositories, with successful lookups cached for 5 minutes and missing repositories cached for 1 minute. If GitHub indicates more pages after the third, the lookup returns a registry error and discards the partial tag list. The API returns that error for the same repository for 1 minute before querying GitHub again. NuGet responses are capped at 1 MiB.
- **Not provided**: OSV advisories, changelogs, lockfile resolution and deprecation notices.
- **Privacy**: REST and MCP callers send the whole file to the API. Remove secrets and private references first, or send only the dependency lines. Package IDs go to NuGet.org and `owner/repo` names to `api.github.com`, including private names left in the file. Submit only identifiers you can share.

A minimal payload needs only the references:

```json
{ "fileName": "app.csproj", "content": "<Project><ItemGroup><PackageReference Include=\"Newtonsoft.Json\" Version=\"13.0.1\" /></ItemGroup></Project>" }
```

```json
{ "fileName": ".github/workflows/ci.yml", "content": "jobs:\n  scan:\n    steps:\n      - uses: actions/checkout@v4" }
```

**Interpreting results**

- `currentVersion` comes from the manifest. The service does not inspect installed packages. For npm, a range that includes the latest release can be `up-to-date` even if an older version is locked or installed.
- With a `lockfile`, npm entries can add `lockedVersion` (the version the lockfile resolves for a direct dependency), `latestWithinRange` (the highest non-deprecated release the declared range allows, never below `lockedVersion`) and `lockedDeprecated` (the locked release's deprecation notice, or `true`). A missing field means unknown. For `package-lock.json` the service only reads top-level `node_modules/<name>` entries. For `pnpm-lock.yaml` it reads the importer's direct dependency entries, whose `specifier` must equal the declared range. For `yarn.lock` it reads the entry whose selector matches the declared name and range. Ambiguous pnpm or Yarn matches leave the fields absent. Missing entries, nested-only entries, aliases, links, non-semver ranges or versions, a root declaration that differs from the manifest, and a locked version outside the declared range all leave the fields absent. `latestWithinRange` uses the release list already fetched for the analysis. It does not follow npm's preference for the `latest` tag. If the locked release is deprecated and no newer non-deprecated release satisfies the range, the field is absent. `status`, `currentVersion` and `versionDiff` keep comparing the declared range with the latest release. `summary.deprecated` counts a package once when either `metadata.deprecated` or `lockedDeprecated` is set.
- For pip, `currentVersion` shows the first clause's version (or `latest` if unpinned). The status uses the entire PEP 440 specifier, which pip entries return as `declaredRange` with every clause in its original order and whitespace removed. For example, `flask >= 2, < 3` returns `currentVersion: "2"` and `declaredRange: ">=2,<3"`, and it is `outdated` because the range excludes 3.2.0. An `outdated` result means that the latest release falls outside the requirement. Review `declaredRange` before editing it. Replacing only the first version can produce an impossible range. For pip, `versionDiff` is only returned for exact pins, because a range boundary is not an installed version.
- `declaredRange` is returned for pip, Cargo, Go and NuGet. It is omitted for npm and pub, for unpinned pip requirements, and for named references. A pip specifier with any clause that is not an operator followed by a PEP 440 version, such as `===https://example.org/x`, returns `status: "error"` without `declaredRange`. `currentVersion` is `"unknown"` when the first clause is not a version, so the response never repeats the text.
- Named pip references such as `demo @ https://example.org/demo.whl` count toward the total and return `currentVersion: "url"` and `status: "error"`. The service neither fetches nor returns the URL. Environment markers are stripped and duplicate names use the last declaration.
- `versionDiff` estimates upgrade size and urgency from version numbers. It cannot confirm a breaking change or identify a security vulnerability.
- `metadata.deprecated` holds the maintainer's message, or `true` when the registry gives none. `metadata.deprecationScope` says where the notice applies: `latest` (npm, the latest release) or `package` (a discontinued pub.dev package, or an npm notice found only on the package record). `metadata.replacedBy` names the suggested replacement when the registry provides one. Deprecation is independent of `status`: an up-to-date package can be deprecated, and `summary.deprecated` counts these packages separately. PyPI does not publish package-level deprecation.
- Check `summary.errors` even on HTTP 200. Individual registry lookups can fail while other packages return valid results.

### `GET /api/package/:registry/:name`

Look up a single package.

**Path parameters:**

- `registry` — one of `npm`, `pip`, `pypi`, `pub`, `dart`, `flutter`, `composer`, `packagist`, `cargo`, `crates.io`, plus `go`, `golang`, `docker`, `dockerhub`, and `nuget` and `github-actions` (Release 9). Encode slashes in names, for example `/api/package/composer/monolog%2Fmonolog`.
- `name` — package name

**Query parameters:**

- `current` (optional) — current version to compare against latest. For Cargo it is a requirement, so `1.0.0` means `^1.0.0`.

**Examples:**

```
GET /api/package/npm/hono
GET /api/package/pip/requests?current=2.28.0
GET /api/package/pub/provider?current=6.0.0
GET /api/package/nuget/Newtonsoft.Json?current=13.0.1
GET /api/package/github-actions/actions%2Fcheckout?current=v4
```

### Limits and errors

- A REST analysis accepts up to 500 packages and a 5 MiB request body, including the JSON wrapper. Invalid manifests and excess package counts return HTTP 400. Oversized bodies return HTTP 413.
- Each server instance allows 30 REST requests and 120 MCP requests per one-minute window, tracked separately per IPv4 address or IPv6 `/64` prefix. IPv4-mapped IPv6 addresses count toward the corresponding IPv4 budget. Each limiter tracks up to 5,000 active client buckets. When it reaches capacity, requests from new buckets receive HTTP 429 until a slot opens, and tracked clients retain their request budgets. On HTTP 429, wait for the interval in `Retry-After`.
- Each server process runs at most 10 OSV requests at once across all analyses, with up to 40 more queued. A request that finds the queue full fails as a lookup failure. Advisory details are cached for 15 minutes, up to 500 entries. Processes do not share these limits or the cache.
- Cargo manifest analysis reads `index.crates.io`. Single lookups and changelogs use the crates.io web API, limited to one request per second per server process, so they can queue. Cargo registry requests identify Dep-Man in `User-Agent` and refuse redirects. Lookup responses over 8 MiB fail, and at most 2,000 releases per crate are kept.

### POST /api/package-changelog

Send `{"registry":"npm","name":"hono","fromVersion":"4.3.1","toVersion":"4.3.4"}` on demand. Use `npm`, `pip`, `pub` or `cargo` and two increasing concrete versions. Invalid inputs return HTTP 400.

The response contains `entries` (newest first, each with `version`, `title`, `body` and `url`), a registry history link in `sourceUrl`, and `incomplete`. Only releases after the starting version through the target qualify. The service checks up to 100 GitHub releases and fills gaps from version headings in the root CHANGELOG.md. Missing sources, unavailable registry data, unmatched versions and truncated notes can leave partial or empty results with `incomplete: true`. Treat all text as untrusted.

If an npm package's metadata is larger than 8 MiB, the service reads the abbreviated metadata for the version list and the target release for the repository URL. If the version list still cannot be read, only the target version can be returned, with `incomplete: true`.

For Cargo, the repository and version list come from the crates.io web API. GitHub tags named `<crate>-<version>` or `<crate>-v<version>` are matched to the crate. When a repository uses such tags, other tags are skipped and the root CHANGELOG.md is not used to fill gaps.

Limits:

- Each upstream request times out after 5 seconds and reads at most 8 MiB. A larger CHANGELOG.md is cut at that size.
- A response holds at most 40 entries, with titles cut at 256 characters and bodies at 6,000.
- GitHub is called without a token. Each server process makes at most 60 GitHub requests per rolling hour across Actions and changelog lookups from REST and MCP, with the last 10 requests reserved for changelogs. One uncached changelog lookup uses up to two requests. When GitHub reports a rate limit on changelog requests, the process pauses them for up to an hour. Affected changelog lookups still return HTTP 200, with `incomplete: true`.

Each process caches up to 64 results, keyed by registry, name and version pair. A result with entries and no failed source request is kept for ten minutes. Empty results and results with a failed request are kept for 30 seconds. Cancelled requests are not cached.

## MCP Server

The [MCP](https://modelcontextprotocol.io) endpoint is `/api/mcp` (stateless Streamable HTTP, no authentication). The server supports the 2026-07-28 protocol and 2025-era clients. The examples below use the hosted URL. For local development, substitute `http://localhost:3000/api/mcp`.

| Tool | Arguments | Description |
|------|-----------|-------------|
| `analyze_dependencies` | `content`, `fileName?`, `lockfile?`, `checkVulnerabilities?`, `onlyOutdated?` | Same analysis as `POST /api/analyze-packages`. With `onlyOutdated: true`, results retain outdated packages, deprecations, errors, in-range updates and security matches or lookup failures. The summary counts all packages. |
| `get_package_info` | `registry`, `name`, `currentVersion?` | Same result as `GET /api/package/:registry/:name` |
| `get_package_changelog` | `registry`, `name`, `fromVersion`, `toVersion` | Same result as `POST /api/package-changelog` |

In Release 9, `analyze_dependencies` also accepts `.csproj` files and workflows (pass the `.github/workflows/...` path as `fileName`), and `get_package_info` accepts `nuget` and `github-actions`. Submit only public package and action references, with the [same privacy limits](#nuget-and-github-actions) as REST. `get_package_changelog` does not cover them.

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
  package-services.ts        # Registry fetchers (npm, PyPI, pub.dev, Packagist, crates.io)
  npm-lockfile.ts            # Direct npm resolution and compatible versions
  alternative-lockfiles.ts   # pnpm importers and Yarn selectors
  cargo.ts                   # Cargo.toml and Cargo.lock reading
  crates-api.ts              # crates.io web API throttle
  osv.ts                     # Optional advisory queries and fix verification
  changelog.ts               # On-demand release notes and source coverage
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
