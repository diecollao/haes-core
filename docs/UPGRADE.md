# Release upgrade protocol

For current installations, use `haes update --dry-run` to preview the upgrade and `haes update --yes` to retain the installed execution mode. Supply `--mode native` or `--mode managed` only to switch modes. The shared CLI keeps the prior installation for `haes rollback`. See [updating and rollback](INSTALL.md) for scope flags and recovery. The procedure below describes the standalone legacy Codex installer.

1. Obtain an immutable semantic-version release from the canonical `haes-core` repository.
2. Verify the archive SHA-256 from the release metadata; inspect release notes and compatibility notes.
3. Run `python install.py doctor --codex-home PATH`, then package tests in a disposable Codex home.
4. Run `python install.py update --codex-home PATH`; keep the prior release and backups.
5. Run `python install.py verify --codex-home PATH`, restart Codex, then check one routine prompt and one material workflow in a disposable project. A configured local catalog overlay remains external to the source tree and is carried forward.
6. If managed files drift, stop and reconcile the local edit before retrying. Never edit the install manifest to bypass its SHA checks.

## Router ledger namespace transition in v1.3.0

Finish active HAES sessions before updating, then restart Codex so all new work uses the installed router and its `task-router/data-haes-v2` namespace. On first startup, v1.3.0 seeds the new namespace from a consistent, validated snapshot of `task-router/data-haes`. The old namespace remains intact for the previous release and is not modified by this seed. Verify the installation and confirm the new router starts successfully before resuming tasks.

The installed manifest records the canonical version and package-manifest SHA-256. A different package manifest under the same version fails verification, which prevents silent divergence. Publish immutable semver releases; never replace the bytes of an already released version.

## Rollback

Run `python install.py rollback --codex-home PATH`. The installer checks installed managed hashes and verifies every backup before restoring the prior release/integration. Legacy migration rollback restores full snapshots. It retains router data, old releases, and backups. Rolling back after v1.3.0 points the prior version at the intact old namespace; v2-only records are retained for a later re-upgrade and are not automatically merged into the old ledger. User edits made after installation cause a safe stop; review and reconcile them manually.

The SHA-256 checks detect accidental corruption or drift. They do not authenticate the publisher; verify the release archive checksum through the canonical repository's authenticated release channel.
