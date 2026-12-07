# Versioned releases

HAES Core uses semantic versioning. `VERSION` identifies the source and package version. The version tag is `v<version>`. Ship `HAES-Core-<version>.zip` and its `SHA256SUMS` together at the canonical release page. Keep published tags and asset bytes immutable. The installer records the package and managed file digests locally. [Canonical GitHub releases](https://github.com/diecollao/haes-core/releases)

1. Update the version and release notes, verify the intended files and destination, and obtain publication authorization. Run the router, installer, source and artifact checks. [Development and CI checks](CONTRIBUTING.md)
2. Verify required CI checks on the exact release commit. From that revision, run `python -B build_package.py --source-commit FULL_COMMIT_SHA` to bind the manifest's `sourceCommit` to the release. Verify the ZIP and manifest, then attach the ZIP and matching checksum to its version tag.
3. For a repository visibility change, audit the exact candidate and server-visible history, refs, release assets, repository metadata and Actions surfaces before making the change. Resolve disclosure findings first. Verify anonymous access to the source, release metadata and both assets once public.

For an upgrade, use the new release's installer against the intended Codex home. Use `doctor` and `verify` to identify drift before switching releases. Rollback restores the prior integration from its local backup and retains router and developer state. See [installation](INSTALL.md) and [update compatibility](UPGRADE.md).

## 1.3.0

- Uses the user's actual implementation request as authorization provenance for a versioned contract. Router exact-phrase scope approval is no longer the normal user workflow; short confirmation remains available for genuine ambiguity. Same-scope technical transitions and rework proceed without another user turn.
- Removes repository-adoption prompts from ordinary work. Global HAES applies in unadopted repositories; explicit initialization and maintenance remain opt-in.
- Makes technical acceptance the HAES delivery result. A separate human decision remains available when the user provides it, but is not required to deliver work already authorized by the request.
- Keeps independent candidate review, documentation checks, required specialist review, native Codex permission gates and restrictions on consequential external actions.
- Migrates the active router ledger to `task-router/data-haes-v2` using a consistent validated snapshot of the legacy state on first startup. The old namespace remains intact for the prior release. Rollback points to the old namespace and retains v2-only records without automatically merging them; finish active sessions and restart Codex during update. [Upgrade details](UPGRADE.md)
- Includes a scoped policy decision and evidence audit. Source and deterministic checks establish the former exact-phrase contract and separate human-review gates. Metadata-only native traces cannot reveal combined-reply, Markdown or repository-readiness prompt content, so the release makes no claim about those user-visible loops. Fixture results are limited to exercised cases; no general prevalence or model-quality claim is made. [Decision and evidence](decisions/autonomy-by-default.md)

## 1.2.3

- Adds public architecture and workflow documentation, contribution guidance and a private vulnerability reporting policy.
- Ships the first MIT-licensed stable package. The same MIT license is in the source tree, complete ZIP and installed router runtime. Bundled dependencies retain their own notices. [MIT license](../LICENSE)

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
