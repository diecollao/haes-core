# HAES Core

HAES Core is a local engineering workflow for Codex and Claude Code. It distributes standalone role tools for native sessions, with an optional managed router integration that adds enforceable workflow checks where native evidence is supported.

[HAES Core 1.5.0 downloads](https://github.com/diecollao/haes-core/releases/tag/v1.5.0) · [Install guide](docs/INSTALL.md) · [Compatibility](docs/COMPATIBILITY.md) · [Knowledge index](docs/INDEX.md)

## Quick Start

Install Python 3.11 or newer, Node.js 22.13 or newer, and Git. Download the ZIP and `SHA256SUMS` from GitHub Releases, verify the matching SHA-256, and run this command from the extracted directory.

```text
python -B -m haes_cli setup
```

The release also provides a local npm tarball. After verifying its checksum, run `npx --yes ./haes-core-1.5.0.tgz setup` from the directory containing the tarball. To install from source, run `python -B build_package.py`, then `node bin/haes.cjs setup`.

New installs default to Native mode. The setup wizard detects installed runtimes and offers a runtime, global or repository scope, and a configurable role profile. It displays the complete plan for final confirmation before writing files. Use explicit settings for CI:

```text
python -B -m haes_cli setup --runtime codex --mode native --scope global --profile balanced --discover --yes --json
python -B -m haes_cli setup --runtime claude --mode native --scope repository --root PATH_TO_REPOSITORY --profile balanced --yes --json
python -B -m haes_cli setup --runtime both --mode managed --scope global --profile quality --discover --yes
```

## Choose a mode

Native mode copies standalone role tools and instructions into the selected runtime's configuration. It does not register an MCP server. Native runtime sessions execute the shared engineering protocol and local knowledge tools cooperatively.

Managed mode also registers the task router. Codex can use its verified evidence and lifecycle checks, subject to supported model bindings. Claude Managed remains read-only until Claude native evidence readers are available. Existing 1.4.0 or legacy Codex Managed installations keep their detected mode during migration/update unless the user explicitly switches modes.

```text
haes status --json
haes setup --mode managed --runtime codex --scope global --discover --yes
haes config --mode native --dry-run --json
haes config --mode native --yes
haes update --mode managed --yes
haes rollback --yes
```

`status` reports the installed mode, selected runtime and its router access. Use `config --mode` to change modes in the same version and `update --mode` when updating an older version. Review the summary before switching. [Mode and evidence boundaries](docs/COMPATIBILITY.md)

## Roles and models

One versioned local configuration defines Principal, Engineering Lead, Explorer, Implementer, Reviewer, Domain Specialist and Escalation. Codex and Claude Code have separate model bindings with Economy, Balanced, Quality and Custom profiles. These presets are starting policy hypotheses, not measured universal rankings. The Principal inherits the active native session model. HAES does not silently switch it.

```text
haes agents --json
haes config --codex
haes config --claude
haes config --set codex.lead.mode=fixed --set codex.lead.model=MODEL_ID --set codex.lead.effort=high --yes
haes config export
haes config import --file haes-config.json --yes
```

The Codex adapter can ask its App Server for supported model identifiers and reasoning levels. Claude availability depends on its installed version, account and organization. [Configuration details](docs/INSTALL.md)

## Knowledge and Git worktrees

Both modes provide the local knowledge graph and reviewed knowledge bootstrap. Native installs only the separately allowlisted standalone tooling set. Managed mode retains the verified Codex repository adoption path. Native mode writes knowledge only from an explicitly reviewed selection. Existing adoption artifacts remain available across a mode switch.

The standalone Git helper plans cleanup for linked worktrees whose HEAD matches the selected push ref. Review the full plan before applying it in Native mode.

```text
haes worktree plan --root PATH_TO_REPOSITORY --worktree PATH_TO_WORKTREE --remote origin --ref refs/heads/BRANCH
haes worktree apply --root PATH_TO_REPOSITORY --worktree PATH_TO_WORKTREE --remote origin --ref refs/heads/BRANCH --plan-fingerprint HASH --inactive --yes
```

Native cleanup requires publication checks and the operator's inactivity confirmation. Managed cleanup uses its existing router protocol for ownership and lifecycle evidence. Both retain ambiguous worktrees. [Installation, graph and worktree commands](docs/INSTALL.md)

## Inspect and maintain

```text
haes status --json
haes doctor --discover --json
haes update --dry-run --json
haes update --yes
haes rollback --dry-run --json
haes rollback --yes
haes uninstall --yes
```

Installation, reconfiguration and removal use versioned ownership records and a local transaction journal. A changed managed resource is reported for review. HAES does not delete task history, repository knowledge or unrelated runtime configuration.

## Current evidence

The 1.5.0 Native smoke checks exercised the Codex App Server and Claude Code 2.1.337 on Windows. Both loaded isolated Native installations with no task-router registration. The release page records hosted CI separately. Authenticated workflows, nested delegation, and live model quality, latency and context measurements remain unverified. [Release evidence](docs/RELEASES.md)
