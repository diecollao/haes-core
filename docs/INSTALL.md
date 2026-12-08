# Install and maintain HAES Core

## Requirements and distribution

The shared CLI requires Python 3.11 or newer, Node.js 22.13 or newer, and Git. Codex and Claude Code provide their own model access, permissions and native execution.

Download the versioned ZIP or npm tarball and `SHA256SUMS` from GitHub Releases. Verify the checksum for the file you downloaded. [HAES Core 1.5.0](https://github.com/diecollao/haes-core/releases/tag/v1.5.0)

From an extracted release ZIP, use the shared Python CLI.

```text
python -B -m haes_cli --help
python -B -m haes_cli setup
```

To launch the downloaded npm tarball, run `npx --yes ./haes-core-1.5.0.tgz setup`. This uses the local file. To install from a source checkout, run `python -B build_package.py` and then `node bin/haes.cjs setup`.

The interactive wizard detects installed runtimes and offers Codex, Claude Code or both, an installation scope, an initial role profile, and Native or Managed mode. It shows the exact plan and asks for final confirmation before applying. Use `--dry-run --json` to inspect without writes or `--yes` to apply the declared choices non-interactively. For CI, provide all choices and `--yes`; `--json` returns the plan/result as structured data.

## Native and Managed modes

Native mode copies standalone agents, skills and instructions to the selected runtime, plus a separately allowlisted set of standalone local tools. It does not register a task-router MCP or create the Managed task ledger. The selected runtime follows the shared protocol cooperatively. Native mode uses the same role configuration, knowledge graph and repository bootstrap tools as Managed mode.

Managed mode also starts the task-router MCP. Codex uses verified Codex-native evidence paths for its managed workflow, subject to supported model bindings. Claude Managed exposes read-only inspection until Claude request provenance, subagent lifecycle and workspace evidence can be read and verified.

New installations default to Native. Existing 1.4.0 Managed and legacy Codex Managed registrations are detected and retained during migration or update unless a mode switch is requested. Use `update` for an installed older shared-CLI version; `setup` is for a new scope or the already-installed package version. Existing adoption artifacts are preserved. Inspect the current selection first:

```text
haes status --json
```

Use `setup --mode` when explicitly changing a setup's mode. Use `config --mode` to change modes without changing package versions. Use `update --mode` when upgrading an older installed release:

```text
haes setup --runtime codex --mode native --scope global --profile balanced --discover --yes
haes setup --runtime both --mode managed --scope global --profile quality --discover --dry-run --json
haes config --mode managed --dry-run --json
haes config --mode managed --yes
haes update --mode native --dry-run --json
haes update --mode native --yes
```

Global settings use each selected runtime's account home. Repository scope requires a Git checkout and writes runtime-native project configuration. Machine-specific model bindings, installation state, journals, backups and task history stay outside shared repositories.

## Roles and profiles

The versioned local configuration separates role meaning from runtime binding. Roles are Principal, Engineering Lead, Explorer, Implementer, Reviewer, Domain Specialist and Escalation. Codex and Claude Code each receive independent model and effort bindings. Economy, Balanced, Quality and Custom presets are editable policy hypotheses. They do not rank models universally.

The Principal inherits the active runtime session model. HAES does not alter that choice or change authentication. Codex can query its installed App Server for available identifiers and efforts. Claude model access depends on the installed client, account and organization. A profile selection cannot prove that a user's account can run a particular model.

```text
haes agents --json
haes config --codex
haes config --claude
haes config --profile custom --set codex.lead.mode=fixed --set codex.lead.model=MODEL_ID --set codex.lead.effort=high --yes
haes config --mode native --set claude.lead.mode=fixed --set claude.lead.model=sonnet --set claude.lead.effort=high --dry-run --json
haes config export > haes-config.json
haes config import --file PATH_TO_CONFIG_JSON --yes
haes doctor --discover --json
```

`config export` and `config import` carry role preferences only. Keep credentials, conversations and runtime task state out of exported files.

## Knowledge tools and project setup

Use `haes graph` to query the local repository knowledge index. With no action it validates the index. Supported actions are `find`, `domain`, `node`, `related`, `impact`, `validate` and `export`. The graph reads existing linked documentation and optional metadata. It remains local and source documents remain authoritative. `haes init plan` prepares a read-only plan for new knowledge. Apply requires the reviewed selection; Native bootstrap writes only the approved `docs/INDEX.md` scope.

```text
haes graph validate --root PATH_TO_REPOSITORY
haes graph find "release process" --root PATH_TO_REPOSITORY
haes graph impact src/example.py --root PATH_TO_REPOSITORY
haes init plan --root PATH_TO_REPOSITORY
haes init apply --root PATH_TO_REPOSITORY --selection SELECTION_JSON --yes
```

Native mode uses the shared graph and bootstrap tools without router registration. Managed Codex mode supports repository adoption using an explicit Codex request and a reviewed fingerprint for each repository, or the operation-specific approval path. Existing adoption receipts and artifacts remain intact across a mode switch. See [repository adoption](ADOPTION.md#explicit-codex-requests) for request-based initialization and updates.

## Safe Git worktree cleanup

The CLI can inspect a worktree and prepare a removal plan when its branch publication is verifiable. Native cleanup requires a fully qualified destination ref and an operator confirmation that the checkout is inactive.

```text
haes worktree plan --root PATH_TO_REPOSITORY --worktree PATH_TO_WORKTREE --remote origin --ref refs/heads/BRANCH
haes worktree apply --root PATH_TO_REPOSITORY --worktree PATH_TO_WORKTREE --remote origin --ref refs/heads/BRANCH --plan-fingerprint PLAN_HASH --inactive --yes
```

Review the exact fingerprint in the current plan. The helper checks a clean, registered linked worktree, its local recovery history, and the exact branch tip at the configured push endpoint. The `--inactive` flag supplies the operator's assertion. Use the task-router's cleanup protocol when running HAES in Managed mode.

## Status, update and recovery

```text
haes status --json
haes doctor --json
haes update --dry-run --json
haes update --yes
haes doctor --recover --yes --json
```

Status reports the installed version, mode, selected runtimes and available access level for the active scope. Re-run the same `--scope` and `--root` used at installation for repository-scoped maintenance.

Updates and mode changes plan files before writes. Versioned installation manifests record owned files, sections and JSON keys. A local lock and transaction journal record before and after states. Recovery restores only files that still match one of those states. Later independent edits stop recovery for review.

## Rollback and removal

`rollback` restores the previous HAES configuration for the chosen scope, including a prior mode or version when a checkpoint exists. It refuses to overwrite changed files, legacy resources or preferences changed in another scope. `uninstall` removes only resources recorded as HAES-managed. Both commands check for changes and preserve conflicts. They retain router history, shared knowledge, cached releases and unrelated runtime settings.

```text
haes rollback --dry-run --json
haes rollback --yes
haes uninstall --dry-run --json
haes uninstall --yes
```

Use the original scope for each operation. If a runtime was configured globally, inspect that global scope before creating a separate repository installation.

## Marketplace discovery

The Codex and Claude marketplaces expose a shared discovery-only plugin. The plugin explains setup and points to the same CLI; it does not register a router or duplicate runtime tools. Check the marketplace list before adding the checkout so the same marketplace is not registered twice. Adding the marketplace lists the guide; run the CLI once for the desired scope and runtime rather than installing the plugin as a second copy of HAES.

```text
codex plugin marketplace list
codex plugin marketplace add PATH_TO_HAES_CHECKOUT
codex plugin list --marketplace haes-core --available --json
claude plugin marketplace list
claude plugin validate plugins/haes-discovery
claude plugin marketplace add PATH_TO_HAES_CHECKOUT
claude plugin marketplace list
```

The Codex listing and Claude Code 2.1.337 local validation/registration checks are 1.4.0 Windows observations, not a fresh 1.5.0 run. A marketplace entry only makes the discovery guide available. Use the CLI to install a selected mode.

## Legacy Codex installation

The v1.3.0 `install.py` interface remains for existing installations that have not switched to the shared CLI:

```text
python install.py doctor --codex-home PATH_TO_CODEX_HOME
python install.py verify --codex-home PATH_TO_CODEX_HOME
python install.py update --codex-home PATH_TO_CODEX_HOME
python install.py rollback --codex-home PATH_TO_CODEX_HOME
```

Do not interleave the legacy installer with the shared CLI on the same home. New shared-CLI setup detects the prior installation and preserves its version, preferences and repository adoption artifacts. It retains Managed mode until a mode switch is explicitly requested.

## Security, privacy and teams

Native mode relies on the host runtime following installed instructions. Managed Codex adds router checks to the actions and evidence passed through that router. A Managed Claude router is read-only until Claude evidence readers are implemented. Neither mode overrides native authentication, sandbox, tool permissions or organization policy.

Personal role bindings, auth, local runtime state, journals, records and backups stay outside shared repositories. Teams can share source policy and marketplace discovery. Each developer selects Native or Managed for their installed runtime and account. Never add credentials, local task state, private model preferences or machine-specific paths to shared source control.
