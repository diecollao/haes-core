# HAES Core adoption

This page describes Managed Codex repository adoption. In Native mode, `haes init plan` and `haes init apply` use the reviewed local knowledge bootstrap. Mode changes preserve existing adoption artifacts. See the [installation guide](INSTALL.md#repository-initialization).

## Global Codex installation

The installer adds HAES instructions and native roles to the selected Codex home. Fresh sessions receive the global workflow. Project instructions remain applicable and supply project-specific conventions. Installation does not scan or rewrite projects.

## Repository readiness

Open a repository normally. The Principal reads the local instructions and knowledge index or equivalent, then checks repository readiness. A read-only question or mechanical correction does not prompt for adoption. Global HAES applies to material work in an unadopted repository without an adoption prompt; the actual request scopes the feature task.

| Choice | Effect |
|---|---|
| `INIT` | Explicitly authorize repository adoption against a reviewed inventory. |
| `GLOBAL_ONLY` | Explicitly defer repository adoption for this native thread. Global HAES remains available. |
| `OPT_OUT` | Explicitly suppress future adoption prompts for this Git repository until enabled. Global HAES remains available. |

The Principal continues feature work under global HAES regardless of repository adoption preference. An explicit user request can authorize Managed initialization or an update of existing adoption. Feature implementation and repository adoption each require authorization for their stated scope. The shell flag `--approved` is for a developer running the command outside a native session.

Resolve `RUNTIME_ROOT` from `runtimeRoot` in `haes-core/installation.json` under the effective Codex home. Run the registered release's command from anywhere inside the Git checkout. The optional `--codex-home` flag selects a different installed home.

```text
node RUNTIME_ROOT/scripts/haes-repository.mjs status --root .
node RUNTIME_ROOT/scripts/haes-repository.mjs plan --root .
node RUNTIME_ROOT/scripts/haes-repository.mjs init --root . --approved --plan-fingerprint PLAN_FINGERPRINT
node RUNTIME_ROOT/scripts/haes-repository.mjs doctor --root .
```

| Status | Meaning and action |
|---|---|
| `NOT_INITIALIZED` | No recognized project installation. Run `plan` to inspect existing evidence and the exact proposed paths. |
| `PARTIALLY_INITIALIZED` | At least one managed artifact is missing or a transaction was interrupted. Use `doctor`, then explicitly authorize `repair` when the evidence supports recovery. |
| `INITIALIZED` | Manifest and managed artifacts agree with an available global release. |
| `UPDATE_AVAILABLE` | A verified older project version is installed. Authorize `update` to replace unchanged managed assets with the registered release's assets. |
| `INVALID_INSTALLATION` | The release registration, project manifest, managed asset, or managed path cannot be verified. Run `doctor` and resolve reported conflicts before retrying. |
| `OPTED_OUT` | A persistent preference suppresses adoption prompts. `doctor` still reports the checkout's underlying state. |

The read-only `plan` includes the existing bounded knowledge bootstrap inventory and the observed paths for instructions, skills, roles, configuration, and CI. The operation only writes `.haes/adoption.json`, `.haes/config.json`, `.agents/skills/haes-project-orientation/SKILL.md` and `.codex/agents/haes_project_explorer.toml` by default. Those paths must be eligible for version control. Existing instructions, native configuration and unrelated shared files are preserved. The local skill and role follow the Codex runtime's project discovery and trust rules.

For an absent `docs/INDEX.md`, the owner can separately approve adding that exact path and supply a reviewed bootstrap selection. Use `init --approved --plan-fingerprint PLAN_FINGERPRINT --approve-index --selection REVIEWED.json` in a manual shell. In Codex the phrase is `approvalPhraseWithIndex` and the command uses `--native-approval` instead of manual flags. Select existing, verified documents only. The tool verifies the selection against the current inventory and checks the graph after writing the index. `doctor` also reports existing graph issues. It leaves existing knowledge maps and project-specific conventions intact.

## Explicit Codex requests

Codex can apply a reviewed init or update plan using the actual user request in the active chat. One request can cover multiple named repositories or all the user's personal projects. For a personal-project request, the Principal reviews the inventory, verifies each checkout's identity and ownership, and supplies `--personal-project` for each matching target. HAES uses this assertion as local operator evidence. It cannot determine project ownership.

For each in-scope repository, inspect its current plan:

```text
haes init plan --root PROJECT --inspect-native-request --personal-project
haes init apply --root PROJECT --native-request MESSAGE_ID --plan-fingerprint PLAN_FINGERPRINT --personal-project
haes init update --root PROJECT --native-request MESSAGE_ID --plan-fingerprint PLAN_FINGERPRINT --personal-project
```

Use the operation reported by `nativeRequest.operation` and the reference reported by `nativeRequest.messageId`. Omit `--personal-project` for explicit named targets. The equivalent installed commands are `haes-repository.mjs plan`, `init` and `update` with the same options. Review each project's inventory, known artifacts and status before writing. The original request can supply the same reference for several checkouts. A new plan is required if the target, installation, state or reviewed evidence changes. A completed rollback invalidates earlier requests for that checkout.

Inspection reports the matching reference, operation and scope. Apply checks local user events for the active chat, a recent request, eligible scope and later withdrawal or narrowing. Missing or ambiguous evidence leaves the operation unapplied. The lexical checks cover explicit wording. The Principal interprets the actual request and its constraints. The local journal records the message reference and digest with the plan challenge. The native request authorizes the standard adoption artifacts for that checkout. Knowledge index creation, repair, rollback, opt-out, re-enabling, pushes and production deployment each retain their own authorization path.

## Maintenance and rollback

Use `repair`, `update`, `rollback`, `opt-out`, or `enable` with `--approved` in a manual shell. For the native exact-reply path, `status` provides the applicable `approvalPhrases` and the operation takes `--native-approval`. Explicit Managed init and update requests can use the request-based path above. Use `global-only` and `reset` in the current native thread to set or clear its deferral. `reset` does not clear persistent opt-out. `enable` clears persistent opt-out and does not initialize the repository.

Preferences and transaction records live under `haes-core/repositories/` in the effective Codex home. Opt-out follows the real Git common directory across linked worktrees. Separate clones have separate choices. A move on the same filesystem preserves the identity where the filesystem supplies a stable file ID. Rollback records are specific to each checkout and retain preimages from up to 12 operations. Rollback applies the latest local transaction in reverse, stops at later edits, and leaves unrelated files intact. An interrupted transaction can be resumed with `repair` or reversed with `rollback`. An existing unsupported manifest, path conflict, or edited managed file requires explicit local resolution.

Updates replace prior assets only when their bytes match a recognized version. The currently registered release verifies its asset catalog using the SHA-256 from installation. A retained previous release can provide a distinct verified catalog. A developer with a fresh home may update an older installation when its asset hashes match a supported catalog. A distinct older catalog must be available and verified before its files can be replaced.

When observed native adoption writes are the only changes on a clean Git base, the command records the exact resulting snapshot and its local authorization as an adoption baseline. The Principal can include its digest in the feature contract. The router verifies the receipt, the registered asset catalog, the completed transaction, the observed native adoption evidence and the current Git snapshot. The baseline paths remain part of the candidate and must retain their bytes and Git index state through delivery. A different native thread or a checkout with unrelated edits follows the existing clean integration rule.

## Standalone knowledge bootstrap

The existing commands support an independent task that only authorizes a knowledge index. Start with the read-only inventory.

```text
node RUNTIME_ROOT/scripts/haes-bootstrap.mjs plan --root PROJECT
```

The release installer also resolves the same registered runtime on your behalf.

```text
python install.py bootstrap --codex-home CODEX_HOME --root PROJECT --mode plan
```

`plan` is bounded and read-only. It lists existing documentation and code evidence, duplicate candidates, the index state, and an inventory fingerprint. It does not infer architecture or establish ownership. Review actual sources and select only documents that form a useful durable map. If there are no authoritative documents, do not create an empty index.

To apply a reviewed selection, the task must already authorize this exact repository and `docs/INDEX.md` write, and the repository owner must be confirmed. The selection JSON schema is `haes.knowledge-bootstrap.selection.v1`; it must set `reviewed: true`, contain the current `planFingerprint`, and name at least one existing Markdown source with a short review reason. Then run:

```text
node RUNTIME_ROOT/scripts/haes-bootstrap.mjs apply --root PROJECT --selection reviewed-selection.json --owner-confirmed --approved-scope docs/INDEX.md
```

The command refuses implicit scope, stale inventory, unsafe symlinks, and replacement of an existing index. Repeating an identical apply is idempotent. The flags record the confirmed ownership and approved path for the local command.
