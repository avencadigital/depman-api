# Dep-Man product roadmap

**Proposed positioning** — Dependency Health & Update Assistant

Dep-Man should help developers decide which dependencies need attention, why an update matters, and which version to choose. **Launch the MCP server first**, then improve dependency health analysis across existing ecosystems. PHP through Composer remains the first language expansion.

This roadmap covers the REST API, MCP server, VS Code extension, and Chrome extension. The release numbers indicate a proposed sequence. Priorities reflect estimated reach, implementation effort, and reuse across clients. Validate them against user requests and adoption before committing to dates.

## Current coverage

See [TASK.md](TASK.md) for the local verification record and deferred Chrome work. The table includes unreleased API, MCP and VS Code features.

**Publication status (2026-12-17)** — API `62ecb15` is published on EasyPanel, and smoke tests of health, npm, pip, pub and the three MCP tools are complete. This supersedes earlier notes that API publication or deployment is open. VS Code `ab41be2` is in Git, but 4.0.0 is not published. Chrome is deferred. Release 7 is live on the API at `e840c83`. The VS Code changes are in `782a915` and await Marketplace publication. Release 8 is live on the API at `68b7039`, with production smoke tests passed. Release 9 is live on the API at `890c6b3`. VS Code changes for both releases are in `02d5728`. Marketplace publication is paused.

| Ecosystem | Manifests | Coverage |
| --- | --- | --- |
| JavaScript and TypeScript | `package.json` | npm, Yarn, and pnpm projects |
| Python | `requirements.txt` | pip projects |
| Python | `pyproject.toml`, `environment.yml`, `environment.yaml` | VS Code supports uv and Conda projects. The REST API does not yet parse these files directly. |
| Dart and Flutter | `pubspec.yaml` | pub projects |
| PHP | `composer.json` | Direct Packagist packages in require and require-dev. VS Code can edit simple numeric constraints. |
| Rust | `Cargo.toml` | Direct crates.io dependencies, with locked versions from `Cargo.lock`. See the [Cargo limitations](TASK.md#8-rust-and-cargo-release-7-verified-locally). |

Track support per client. For each new format, document which clients can analyze files and which can apply edits. Use shared examples to verify that the same input produces consistent recommendations across clients. Preserve the existing [REST contract](test/rest-contract.test.ts) as new fields are introduced.

## Proposed releases

The first two MCP tools already use the shared analysis service. Shipping them with current ecosystem coverage lets developers use Dep-Man in their agents while the same analysis improves across all clients.

| Release | Scope | What developers can do |
| --- | --- | --- |
| 1 | MCP launch | Connect an agent, analyze a manifest, and look up a package using the published server. |
| 2 | Deprecation notices | See maintainer guidance even when a dependency is up to date. |
| 3 | Lockfiles and version ranges | Compare resolved versions with allowed updates, including Python constraints. |
| 4 | Known vulnerabilities | Review advisories and choose a fixed release within the declared range when available. |
| 5 | Changelogs | Review the changes between the resolved version and a proposed update. |
| 6 | PHP / Composer | Analyze direct dependencies in `composer.json`. |
| 7 | Rust / Cargo | Analyze dependencies in `Cargo.toml`. |
| 8 | Go Modules, Docker, and Docker Compose | Review application dependencies and container image versions together. |
| 9 | .NET / NuGet and GitHub Actions workflow analysis | Check .NET package references and the versions of actions used in workflows. |
| 10 | CLI and CI/CD integration | Run checks outside the editor and publish results on pull requests through a Dep-Man GitHub Action. |
| 11 | Java and Kotlin / Maven and Gradle, plus Ruby / Bundler | Extend dependency analysis to JVM and Ruby projects. |

## Responsibilities across clients

| Component | Responsibilities |
| --- | --- |
| Shared analysis service and REST API | Parse manifests, interpret constraints, query registries and advisories, cache results, and calculate update targets. Return optional health fields so existing clients keep working. |
| VS Code extension | Detect manifests and matching lockfiles, map findings to editor positions, display diagnostics and hover details, and apply user-selected updates. |
| Chrome extension | Recognize supported files on repository pages and display findings with source links. Indicate when the page lacks resolution data. |
| MCP server | Expose the shared analysis as structured results. Accept resolution data supplied by the caller and explain missing evidence. |

For Composer, adding a parser to the API is only part of the release. In VS Code, register `composer.json` for activation, file watching, and commands. Map entries in `require` and `require-dev` to editor ranges, generate Composer update commands, and test CodeLens, hover, diagnostics, and sidebar behavior together.

### MCP launch and follow-up

The local server exposes `analyze_dependencies`, `get_package_info` and `get_package_changelog` at `/api/mcp`. Verify the public deployment, test the tools from a clean client configuration, and publish connection instructions before marking the launch complete.

Extend those tools with concise health summaries. Consider dedicated tools as the underlying data becomes available.

| Proposed tool | Purpose |
| --- | --- |
| `get_package_vulnerabilities` | Retrieve advisories and known fixes for a specific package version. |
| `get_dependency_health` | Combine update, security, and maintenance findings across a project. |
| `get_upgrade_path` | Recommend an update sequence and identify steps that require manifest changes. |

## Ecosystem priorities

Priority labels rank work within each section. The release table sets the overall order. P0 covers the first language additions, P1 and P2 cover subsequent expansion, and P3 is exploratory. Effort estimates cover initial manifest analysis. Lockfile resolution and automated edits need separate estimates.

| Priority | Language | Package manager | Primary files | Estimated effort |
| --- | --- | --- | --- | --- |
| P0 | PHP | Composer | `composer.json` | Low to medium |
| P0 | Rust | Cargo | `Cargo.toml` | Medium |
| P1 | Go | Go Modules | `go.mod` | Medium |
| P1 | C# and other .NET languages | NuGet | `.csproj` | Medium |
| P2 | Java and Kotlin | Maven, Gradle | `pom.xml`, `build.gradle`, `build.gradle.kts` | High |
| P2 | Ruby | Bundler | `Gemfile` | Medium |
| P3 | Swift | Swift Package Manager | `Package.swift` | High |
| P3 | Elixir | Hex | `mix.exs` | Medium |

**PHP comes first** because Composer's JSON manifest and public Packagist registry fit the existing analysis workflow. Start with direct dependencies in `require` and `require-dev`. Distinguish package dependencies from PHP runtime and extension requirements.

**Rust follows** because the VS Code extension already handles TOML for Python projects. Reuse the parsing experience while treating Cargo's dependency rules separately. **Go** extends coverage to backend and infrastructure projects where developers can also use the MCP server.

### Infrastructure and automation

Docker and GitHub Actions can benefit teams already using the supported languages. That makes them a higher priority than adding JVM and Ruby support.

| Priority | Ecosystem | Files | What to inspect |
| --- | --- | --- | --- |
| P1 | Docker | `Dockerfile` | Base image references |
| P1 | Docker Compose | `compose.yaml`, `docker-compose.yml` | Service images |
| P1 | GitHub Actions | `.github/workflows/*.yml`, `.github/workflows/*.yaml` | External action references in `uses` |
| P2 | Terraform | `*.tf` | Provider and module constraints |
| P2 | Helm | `Chart.yaml` | Chart dependencies |

## Dependency health

### Release 2 — Surface deprecation notices

**Local status (2026-12-17)** — npm and pub.dev notices include scope and optional replacement. Locked npm releases can carry their own notice. The summary counts each affected dependency once. The VS Code and Chrome extensions display notices. Interactive verification and publication remain open.

The npm integration already reads deprecation metadata from the latest release or package record. Show the maintainer's message and any recommended replacement. Label which release the notice applies to. Once lockfile support lands, also check the exact resolved version, which may be deprecated even when the latest release is maintained.

Keep three signals distinct. **Deprecated** means a maintainer issued a notice. **Archived** describes the repository's explicit status. **Inactive** describes observable maintenance history, such as the date of the last release. Inactivity alone does not establish abandonment.

### Release 3 — Give developers a precise update target

Implemented locally for package-lock.json v1–3, pnpm lock formats 6 and 9, Yarn Classic and Berry. See the [API contract](README.md) for matching rules.

A manifest alone cannot establish the installed version. For example, a project might declare one range, lock one release, and have two different update targets.

| Signal | Example | Meaning |
| --- | --- | --- |
| Declared range | `^4.2.0` | What the manifest permits |
| Locked version | `4.3.1` | What the lockfile records |
| Latest within range | `4.8.2` | Newest release allowed by the declared range |
| Latest available | `5.1.0` | Newest release in the registry |

In this example, offer `4.8.2` as an update within the existing range. Show `5.1.0` separately and explain that it requires a manifest change. Neither recommendation guarantees runtime compatibility. Report the installed version only when a client can verify it locally.

Python status evaluates the full PEP 440 specifier. REST and MCP manifest analysis now expose validated pip constraints in `declaredRange` (see [TASK.md](TASK.md)). When a lockfile is missing or cannot be matched to the dependency, mark the resolved version as unknown.

### Release 4 — Identify known vulnerabilities

Implemented locally as an opt-in check for direct npm dependencies with a matched lockfile version. Other ecosystems report unknown exposure.

1. Send ecosystem, package name, and resolved version to [OSV's batch API](https://google.github.io/osv.dev/post-v1-querybatch/). Fetch advisory details for matching IDs and cache them.
2. Show the advisory link, affected versions, severity when available, and known fixes. With only a declared range, label exposure as potential or unknown. Show lookup failures separately from successful checks with no matches.
3. Recommend a release that addresses the findings within the declared range when possible. Explain when a fix requires changing the manifest or when no fix is known.

For example, if an advisory affects the locked `4.3.1` above and the first fix is `4.3.4`, show that fix alongside `4.8.2` and `5.1.0`. Developers can then distinguish the smallest corrective update from a broader upgrade.

### Release 5 — Review changes before updating

Implemented locally for npm, pip and pub through REST, MCP and the VS Code Review Changelog command.

Fetch and cache release notes when a developer selects an update target. Prefer [GitHub Releases](https://docs.github.com/en/rest/releases/releases), then the repository's `CHANGELOG.md`, registry notes, or a link to version history. For an upgrade from `4.3.1` to `4.3.4`, show releases after `4.3.1` through `4.3.4` and flag gaps in coverage.

Start with maintainer-authored notes and source links. Agents can use those notes to explain migration steps in the context of the user's project.

### VS Code experience

Group the sidebar into **Updates**, **Security**, and **Maintenance**. Count each dependency once in the project total, even when it appears in multiple groups. A fully updated package can still have an advisory or a deprecation notice.

Use inline diagnostics to highlight affected entries. In the hover, show the version evidence, advisory or maintainer message, and available actions such as **Review advisories**, **View changelog**, or **Update to 4.3.4**. Let developers review security fixes separately from routine batch updates.

### P1 — Help teams manage recurring maintenance

- **Maintenance signals.** Add repository archive status and dated activity indicators alongside registry deprecation notices.
- **Ignore and snooze.** Let developers skip a specific release or defer a reminder until a chosen date.
- **Dependency health score.** Explain which findings affect the score and link each finding to an action.
- **CLI.** Provide the same analysis in a terminal with human-readable and machine-readable output.

### P2 — Support team workflows

- **GitHub Action.** Run the CLI on pull requests and highlight dependency changes introduced by the proposed diff.
- **License analysis.** Surface declared licenses and identify packages with missing metadata.
- **Transitive dependencies.** Show which direct dependency introduced a package and where an update could resolve a finding.

## Release 7 — Rust / Cargo

**API deployed. VS Code publication pending.** Checks and limitations are recorded in [TASK.md](TASK.md#8-rust-and-cargo-release-7-verified-locally).

- [x] Parse `Cargo.toml` normal, dev and build dependencies.
- [x] Query crates.io, handling yanked releases and semver requirements.
- [x] Expose Cargo analysis through REST and MCP.
- [x] Add VS Code UI and safe updates.
- [x] Resolve locked versions from `Cargo.lock`.
- [x] Add OSV advisories and changelogs for Cargo.
- [x] Validate across the API and VS Code extension (automated).
- [ ] Test the VS Code extension interactively.
- [x] Show local reasons for skipped declarations and warn about confirmed yanked lockfile versions.
- [x] Deploy API `e840c83` and verify health, npm, pip, pub and the yanked serde 1.0.229 warning via REST and MCP.
- [ ] Publish the VS Code extension.

## Release 8 — Go Modules, Docker and Docker Compose

**API deployed. VS Code publication pending.** The extension changes are committed. Status is tracked in [TASK.md](TASK.md#9-go-and-docker-release-8-verified-locally).

- [x] Parse `go.mod`, Dockerfile and Docker Compose in the API.
- [x] Compare public Go modules and Docker Hub tags.
- [x] Add VS Code recognition and updates.
- [x] Validate across the API and VS Code extension (automated).
- [ ] Test the VS Code extension interactively.
- [x] Deploy API `68b7039` and pass production smoke tests via REST and MCP.
- [ ] Commit and publish the extension.

OSV advisories and changelogs for these formats are not part of the current scope.

## Release 9 — .NET / NuGet and GitHub Actions

**API deployed. VS Code packaged and unpublished.** Status is tracked in [TASK.md](TASK.md#10-nuget-and-github-actions-release-9-verified-locally). Chrome remains deferred.

- [x] Parse `.csproj` `PackageReference` entries and look up NuGet releases.
- [x] Parse external `uses` references in `.github/workflows` files.
- [x] Expose both analyses through REST and MCP.
- [x] Add VS Code recognition and updates.
- [x] Review privacy for names and references sent to external services.
- [x] Add tests and validate the API and VS Code extension (automated).
- [ ] Test the VS Code extension interactively.
- [x] Deploy the API.
- [ ] Publish the extension (on hold).

## Related documents

- [API documentation](README.md)
- [API engineering backlog](TODO.md)
- [Implementation tracker](TASK.md)
- [MCP implementation plan](docs/MCP_PLAN.md)
