# Versioned releases

HAES Core uses semantic versions and the existing deterministic ZIP builder. Source, router and marketplace package versions must match. Published tags and assets are immutable. npm and marketplace publication are separate external release actions and require explicit authorization.

## 1.6.0

HAES Managed can use one explicit Codex request to initialize or update multiple repositories in scope. Each repository write verifies its own reviewed plan against the current checkout and binds the operation to observed user-message evidence. Creating a knowledge index and other repository maintenance retain their explicit approval workflows.

## 1.5.0

Version 1.5.0 makes Native the default for new installations and retains the existing router in opt-in Managed mode. Existing Managed installations keep that mode unless explicitly switched. Preferences, historical evidence and repository knowledge are retained through explicit mode changes. GitHub Releases carries the ZIP, local npm tarball and SHA-256 checksums. [HAES Core 1.5.0](https://github.com/diecollao/haes-core/releases/tag/v1.5.0)

Validate the exact intended source revision.

```text
python -B build_package.py
python -B tools/test_package.py
npm pack --dry-run
```

The release ZIP and package manifest should be rebuilt after final version and manifest changes. The package builder's local `prepack` check verifies the manifest. `npm pack` creates a tarball and does not publish it. Run local package trials using isolated HAES, Codex and Claude homes.

## Prior 1.4.0 runtime observations

- Codex CLI 0.171.0-alpha.13.2 on Windows returned model identifiers and reasoning levels from App Server `model/list` and recognized the local `haes-discovery` marketplace entry.
- A disposable Claude Code 2.1.337 Windows CLI validated the discovery plugin, registered and listed the local marketplace, and recognized a generated project MCP entry pending native approval.
- These Claude checks did not authenticate, invoke a model or test a Claude Managed engineering session. The runtime and marketplace observations above are attributed to 1.4.0 work and have not been repeated for 1.5.0.

## 1.5.0 verification boundaries

Local Windows checks exercised Native setup without a registered router, mode changes and rollback from 1.3.0 and 1.4.0. The release page links hosted results for the exact release commit. Native checks cover the paths exercised. Authenticated workflows, nested delegation and comparative live model quality, latency and cost remain unmeasured. [Evaluation protocol and results](../router/docs/evaluation.md)

## Release steps

1. Complete tests and native checks for the precise release candidate. Confirm the default Native mode, existing Managed mode retention, both explicit mode switches, same-version configuration, older-version update and rollback paths. Confirm that switching modes preserves role preferences and repository adoption records.
2. Build from the reviewed full source commit with `python -B build_package.py --source-commit FULL_COMMIT_SHA`. Inspect the ZIP manifest and contents, SHA256SUMS, license and bundled dependency notices. Scan the source and archive for machine data and secrets.
3. Verify required hosted CI on that commit. Record the actual matrix result and keep native runtime observations separate from platform CI.
4. Publish the versioned Git tag and ZIP only under existing release authorization. Publish npm and update Codex and Claude marketplace indexes only with their separately authorized validation and target checks.
5. After npm publication, verify `npm view haes-core version`, inspect the published tarball and run `npx haes-core@latest setup` in disposable runtime homes. Only then document online npx as the supported entry point.

Do not attach a locally built artifact to an unrelated commit. Run the source privacy scan before publication. See [contribution and CI instructions](CONTRIBUTING.md), [installation and rollback](INSTALL.md), [runtime boundaries](COMPATIBILITY.md), and the [MIT license](../LICENSE).

## 1.3.0

- Uses the user's implementation request as the normal authorization provenance for material task contracts.
- Applies global HAES in unadopted repositories without prompting to adopt them. Initialization and maintenance remain explicit.
- Uses technical acceptance as the delivery result. Separate human acceptance is recorded only when the user supplies it.
- Retains Codex native candidate review, worktree checks, documentation gates and router state migration to `task-router/data-haes-v2`.

## 1.2.3

- Adds public architecture, contributing guidance, vulnerability reporting and the first MIT-licensed release with dependency notices.

## 1.2.2

- Verifies Windows path and file-handle identity when volume metadata differs.

## 1.2.1

- Normalizes equivalent Windows volume serials in adoption evidence.

## 1.2.0

- Adds versioned repository initialization, adoption receipts, maintenance and rollback.

## 1.1.1

- Treats new public capabilities as material and adds a reviewed repository knowledge bootstrap.

## 1.1.0

- Introduces the Codex-oriented router, policy package, knowledge tools, hooks and evaluation fixtures.
