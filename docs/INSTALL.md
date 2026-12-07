# Installation and maintenance

## Requirements

- Python 3.11 or newer, Node.js 22.13 or newer, and Git on `PATH`. The release includes production npm dependencies and supports offline installation.
- Codex Desktop or CLI with native agents/App Server support for live model work. Installation and local MCP tests do not authenticate or request a model.

## Inspect and install

Get the versioned ZIP and `SHA256SUMS` from the canonical release page. Compare the archive's SHA-256 with the checksum entry for that exact filename, then unpack it to a stable location. Run these commands from the extracted directory. [Canonical GitHub releases](https://github.com/diecollao/haes-core/releases)

```text
python install.py doctor --codex-home PATH_TO_CODEX_HOME
python install.py install --codex-home PATH_TO_CODEX_HOME
python install.py verify --codex-home PATH_TO_CODEX_HOME
```

The installer verifies the package manifest, copies the runtime into `CODEX_HOME/haes-core/releases/<version>/router`, configures the task-router MCP and installs global instructions, roles and skills. Starting with v1.2.3, the package and installed runtime include the MIT license. The runtime retains dependency notices alongside their packages. `AGENTS.md`, `AGENT_ROUTING.md` and `config.toml` are updated only within HAES managed blocks; text and settings outside those blocks remain yours. An unmanaged router MCP or conflicting role/skill stops installation for review. Restart Codex to load the configuration. [License](../LICENSE)

The installation state records the semantic version, package manifest SHA-256, and hashes of the managed files. Personal configuration and runtime state remain under Codex home, outside the source repository. The package has no credentials, personal conversations, or machine paths. Auth, selected models, profiles, unrelated MCPs/hooks, remote memory and paid routing remain under the developer's control.

Version 1.3.0 installs the new `task-router/data-haes-v2` ledger namespace and, on first startup, seeds it from a consistent validated snapshot of the legacy `task-router/data-haes` state. Existing records remain intact for the prior version. Finish active HAES tasks and restart Codex after updating so an old session does not continue against the former router. Run `verify` and confirm the new router starts successfully before resuming work. Rollback points to the old namespace; v2-only records remain available for a later re-upgrade and are not automatically merged into the old ledger. See the [upgrade and rollback protocol](UPGRADE.md).

Global instructions activate proportionally in projects without repository-level HAES. New-project knowledge bootstrap begins with a read-only plan; applying it needs project-owner confirmation and an approved `docs/INDEX.md` scope. No installation scan injects shared files into arbitrary repositories. [Optional repository adoption](ADOPTION.md)

## Knowledge bootstrap

The installer exposes a verified runtime wrapper:

```text
python install.py bootstrap --codex-home PATH_TO_CODEX_HOME --root PROJECT --mode plan
python install.py bootstrap --codex-home PATH_TO_CODEX_HOME --root PROJECT --mode apply --selection SELECTION.json --owner-confirmed --approved-scope docs/INDEX.md
```

The apply operation is guarded by the bootstrap tool's current inventory fingerprint and ownership/scope checks. Plan mode is read-only.

## Existing task-router migration

Do not install over a separately managed router. `doctor` reports the detected installation and state locations. Use the explicit migration only when its legacy installation manifest, source root, and managed blocks validate:

```text
python install.py migrate --codex-home PATH_TO_CODEX_HOME
```

When an existing managed MCP points to a personal catalog, migration copies that catalog to `CODEX_HOME/haes-core/local/runtime-catalog.json` and uses it as a local overlay. The original and copy remain outside the canonical repository. To select another catalog explicitly, add `--catalog-overlay PATH`.

Migration backs up complete original bytes of every changed file before modifying it. It strips exact legacy blocks; if their text was revised, the entire current file must match a historical HAES seed hash and the unique managed markers before it can be replaced. A prior `AGENT_ROUTING.md` that was verified as HAES-seeded is preserved in full in the migration backup while the canonical bounded routing block replaces it. Model/auth/profile settings, unrelated connectors and hooks, both old and HAES state directories, histories, and non-HAES role/skill overrides are preserved. A role or skill is updated only when a historical HAES seed manifest proves the current bytes are still HAES-installed. Overrides are listed in migration state. Ambiguous paths or blocks stop before switching.

An applying migration writes a recovery journal before switching. Following interruption, inspect with `doctor` and run:

```text
python install.py recover-migration --codex-home PATH_TO_CODEX_HOME
```

Recovery either verifies a completed Core install or restores verified backups. A later edit that differs from both journaled states causes a safe stop.

## Doctor, tests and update

```text
python install.py doctor --codex-home PATH_TO_CODEX_HOME
python install.py verify --codex-home PATH_TO_CODEX_HOME
python -m unittest discover -s tests -v
```

The test suite installs into temporary Codex homes, exercises the router using real local MCP stdio, and checks migration, preservation, recovery and rollback. `HAES_SKIP_NATIVE_ADOPTION=1` skips only the Codex App Server portion when CI has no Codex installation; MCP and fixture coverage still runs.

For an update, unpack the new semantic release beside the old one and run its installer. The installer checks release and package hashes and refuses managed drift. Restart Codex after verification. Historical releases and state remain available. [Release upgrade protocol](UPGRADE.md)

```text
python install.py update --codex-home PATH_TO_CODEX_HOME
python install.py verify --codex-home PATH_TO_CODEX_HOME
```

## Rollback

```text
python install.py rollback --codex-home PATH_TO_CODEX_HOME
```

Rollback verifies current managed bytes before restoring them. A first install restores original files; an update restores the previous functioning Core version; an explicit legacy migration restores the verified full-file snapshots and old integration. Router history and versioned runtime directories are retained for recovery. Do not delete task-router state as an uninstall shortcut.
