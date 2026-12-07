# Versioned releases

HAES Core uses semantic versioning. `VERSION` identifies the source and package version. The version tag is `v<version>`. Keep released tags immutable. Ship the ZIP and its `SHA256SUMS` together. The repository is the source of truth for generic behavior and reproducible builds. The installer records the package and managed file digests locally.

To release a tagged build, update `VERSION` and the relevant documentation, validate the router and installer suite, and run the source and artifact scans in [Contributing](CONTRIBUTING.md). Confirm the expected repository owner and private visibility before pushing or attaching artifacts. Wait for the platform CI checks. Attach the ZIP and checksum for the tagged commit.

For an upgrade, use the new release's installer against the intended Codex home. Use `doctor` and `verify` to identify drift before switching releases. Rollback restores the prior integration from its local backup and retains router and developer state. See [installation](INSTALL.md) and [update compatibility](UPGRADE.md).

## 1.2.2

- Verifies a second file handle when Windows path metadata omits the volume serial. The reader checks that both handles identify the same file before accepting the receipt.

## 1.2.1

- Normalizes the equivalent Windows volume serials reported by path and handle stats when verifying an adoption receipt. Exact file identity, bounded reads, and receipt digest checks remain required.

## 1.2.0

- Offers repository initialization, session-only global use, or persistent opt-out before material engineering.
- Adds verified repository status and doctor checks, versioned adoption assets, repair, update and rollback.
- Carries an authorized adoption baseline into the separately approved feature scope without creating a Git commit.

## 1.1.1

- Treats a new externally visible capability as material even when the implementation is small. A separate recorded approval precedes changes or implementation delegation.
- Uses the installed knowledge bootstrap for authorized first-project indexing.
- Updates a previously migrated Codex home while preserving its verified legacy installation record and rollback chain.

## 1.1.0

- Canonical TypeScript router, deployment templates, hook guard, policies, knowledge tooling and evaluation sources.
- Global workflow for projects without repository configuration, and an authorization-scoped bootstrap for new owned projects.
- Release-backed installation, legacy migration, doctor, update and rollback.
- Platform CI and independently testable adoption paths.
