# Glossary

Domain terms used in code, reviews and docs. Keep them exact.

- **Manifest**: a dependency file sent for analysis: `package.json` (npm), `requirements.txt` (pip) or `pubspec.yaml` (pub). Parsed by `parseManifest` (`lib/parsers.ts`).
- **Ecosystem / package manager**: `npm`, `pip` or `pub`. Public registry aliases (`pypi`, `dart`, `flutter`) map onto these.
- **Version requirement**: the version text exactly as written in a Manifest (`^4.0.0`, `>=3.0,<4`, empty when unpinned). Only the Version requirement module (`lib/version-utils.ts`) interprets it; it yields the **display version** (the `currentVersion` field), the **status** (`up-to-date`, `outdated`, `error`) and the **version diff**.
- **Registry lookup**: fetching one package's latest release from its registry (`lib/package-services.ts`). Returns a typed outcome: `found`, `not-found`, or `failed` (with `transient` for timeouts, aborts, network errors, 408/429/5xx). Owns caching, retry and the process-wide concurrency limit.
- **Analysis**: checking every dependency of a Manifest (`analyzeManifest`) or one package (`lookupPackage`) in `lib/analysis-service.ts`. Owns domain input validation; the REST and MCP adapters only do transport checks and map outcomes to responses.
- **REST contract**: the exact HTTP responses the Chrome and VS Code extensions rely on, pinned by `test/rest-contract.test.ts`.
