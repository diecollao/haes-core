# HAES Core

Canonical source and versioned local distribution of the Hierarchical Agent Engineering System for Codex. One global installation supplies the workflow to ordinary Codex sessions, including repositories without HAES files. Developers keep their own Codex account settings, project conventions and runtime ledger.

- [Install, update, verify and rollback](docs/INSTALL.md)
- [Compatibility and security boundaries](docs/COMPATIBILITY.md)
- [Knowledge index](docs/INDEX.md)
- [Global adoption and knowledge bootstrap](docs/ADOPTION.md)
- [Core architecture](docs/ARCHITECTURE.md)
- [Upgrade compatibility](docs/UPGRADE.md)
- [Contributing and CI](docs/CONTRIBUTING.md)
- [Versioned releases](docs/RELEASES.md)

Build the offline-installable ZIP with `python -B build_package.py` from this checkout. The builder compiles the router from source, includes the locked runtime dependencies and generates the integrity manifest and checksum. Release and workspace state directories are generated locally.

The package includes the `agent-system-improvement` skill and a synthetic A/B/C/D scheduler pilot. Clean adoption tests use a disposable home with the real local MCP transport. The package carries the generic code and workflow templates. Runtime state and personal integrations remain local.
