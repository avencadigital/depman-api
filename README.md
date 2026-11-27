<h1 align="center">Dep-Man API • All-in-One Dependency Manager</h1>

<p align="center">
  REST API for analyzing package dependencies and checking for outdated packages across multiple ecosystems.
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

Production API origin: [`https://api.depman.cloud`](https://api.depman.cloud). API routes use the `https://api.depman.cloud/api` base URL.

## Supported Ecosystems

| Ecosystem | File | Registry |
|-----------|------|----------|
| npm / yarn / pnpm | `package.json` | [npmjs.com](https://www.npmjs.com/) |
| pip | `requirements.txt` | [pypi.org](https://pypi.org/) |
| Dart / Flutter | `pubspec.yaml` | [pub.dev](https://pub.dev/) |

## API Endpoints

### `GET /api/health`

Health check.

### `GET /api/analyze-packages`

Returns API documentation and available endpoints.

### `POST /api/analyze-packages`

Analyze a dependency file for outdated packages.

**Request body:**

```json
{
  "content": "<file content as string>",
  "fileName": "package.json"
}
```

- `content` (required) — raw content of the dependency file.
- `fileName` (optional) — helps detect the package manager. If omitted, the API auto-detects the format.

**Response:**

```json
{
  "packages": [
    {
      "name": "hono",
      "currentVersion": "^4.12.3",
      "latestVersion": "4.7.13",
      "status": "outdated",
      "packageManager": "npm",
      "description": "...",
      "homepage": "...",
      "versionDiff": {
        "majorsBehind": 0,
        "minorsBehind": 7,
        "patchesBehind": 0,
        "hasBreakingChanges": false,
        "urgency": "medium"
      },
      "metadata": {
        "license": "MIT",
        "repository": "https://github.com/honojs/hono",
        "lastPublished": "2025-02-20T..."
      }
    }
  ],
  "summary": {
    "total": 12,
    "upToDate": 8,
    "outdated": 3,
    "errors": 1
  }
}
```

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

## Getting Started

**Prerequisites:** Node.js 24+, pnpm

```bash
pnpm install
pnpm dev
```

The local API runs at `http://localhost:3000/api`. In production, use `https://api.depman.cloud/api`.

## Project Structure

```
app/
  api/[...route]/route.ts   # Hono router (all API endpoints)
  page.tsx                   # Minimal landing page
lib/
  cache-service.ts           # In-memory cache with TTL and size limits
  constants.ts               # Registry URLs, validation rules, limits
  package-services.ts        # Registry fetchers (npm, PyPI, pub.dev)
  parsers.ts                 # File format detection and parsing
  retry-util.ts              # Retry with exponential backoff and jitter
  types.ts                   # Shared TypeScript interfaces
  version-utils.ts           # Semver comparison and diff calculation
```

## Key Details

- Auto-detects file format from content when `fileName` is not provided.
- Concurrent registry lookups with configurable concurrency limit (default: 10).
- Retry with exponential backoff for transient failures (timeouts, 429s, 5xx).
- In-memory cache: 5 min TTL for successful lookups, 30s for errors, max 500 entries.
- Version diff includes urgency classification: `none`, `low`, `medium`, `high`, `critical`.
- Input validation: file size (5 MB), filename sanitization, per-registry name patterns and length limits.

## Tech Stack

- **Runtime:** Next.js 16 (App Router)
- **Routing:** Hono
- **Language:** TypeScript 5.9
- **Package Manager:** pnpm
- **Parsing:** semver, js-yaml

## Contributing

Contributions are welcome. To get started:

1. Fork the repository.
2. Create a feature branch: `git checkout -b feat/my-feature`
3. Make your changes and commit: `git commit -m "feat: add my feature"`
4. Push to your fork: `git push origin feat/my-feature`
5. Open a Pull Request.

Please keep PRs focused on a single change. If you find a bug, feel free to open an issue first to discuss it.

## License

MIT — [Avenca Digital](https://github.com/avencadigital)

<p align="center">
  <a href="https://buymeacoffee.com/avenca.digital" target="_blank">
    <img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" style="height: 50px !important;width: 200px !important;">
  </a>
</p>
