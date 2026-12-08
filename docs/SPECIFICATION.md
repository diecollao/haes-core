# Managed Codex operating specification

The [shared methodology](../payload/shared/workflow.md) applies to both modes. The contract, reservation, and adoption controls below describe Managed Codex. Fresh installations start in Native mode. See the [execution architecture](ARCHITECTURE.md) for the standalone tools and runtime boundaries.

## Global workflow

Codex loads the installed global instructions for fresh sessions in the effective Codex home. Project and nested instructions supply local constraints. The Principal chooses direct work, bounded investigation or a material engineering workflow from the ordinary user request. The workflow applies even in projects with no repository-level HAES files. An explicit local override or unavailable runtime binding can change what the session supports.

A new capability or public behavior change is material even when the patch is small. The user's actual request authorizes implementation within its clearly stated scope. Bind that message as provenance to an immutable, versioned contract. Material contract changes need fresh user authorization, while internal technical transitions and same-scope rework proceed automatically. Current installations select bindings from the configured role policy and verified runtime catalog where available. Legacy catalogs retain their Sol 6.2/xhigh Lead floor. The Lead uses bounded workers, explicit dependencies and disjoint ownership where warranted. The configured ceiling is six child threads including the Lead. Codex supplies native execution and the local router records contractual and lifecycle state.

The Principal independently inspects and tests the exact candidate before technical acceptance. Human acceptance remains a distinct decision when the user supplies one; it is not an extra required approval after the original request already authorized delivery. Reviews are cooperative unless their actual runtime permissions are separately verified. A delivered and independently checked documentation decision is required for material work. `BLOCKED` prevents technical acceptance.

## Repository adoption

Read applicable repository instructions and the existing knowledge map. Read-only readiness checks distinguish recognized adoption, missing or conflicting artifacts, updates and explicit opt-out. Global HAES applies in unadopted repositories without an adoption question. Initialization, repair, update, rollback, opt-out and enable remain explicit repository operations. In Managed Codex, an observed request that authorizes normal initialization or update can cover multiple reviewed repository plans. Each apply verifies its current plan and the request evidence. Index creation and other maintenance use their dedicated approval paths. The feature request remains the authorization for clearly scoped feature work; repository adoption is a separate optional operation. Ordinary reads and mechanical changes do not prompt for adoption.

Adoption preserves repository conventions and uses versioned local roles, skills, validation configuration and a manifest. An absent knowledge index can be generated from reviewed authoritative sources with explicit authorization of its exact path. Repair, update and rollback reconcile only known managed artifacts. See [repository adoption](ADOPTION.md) for the command and file contracts.

## Durable state and publication

Contract identity and provenance to the actual user request, reservations, candidate digests, review and per-task worktree records live in a local ledger. Personal preferences, provider credentials, conversation history and memory integrations stay with each developer. Native Codex permissions and confirmation prompts remain authoritative; HAES records do not grant platform permissions. The canonical source includes schemas and generic checks. Release and CI artifacts exclude those local records.

An authorized successful push can initiate worktree cleanup through the delivery protocol. Verify the exact remote/ref and published ancestry, worktree ownership, clean contents and available inactivity evidence before removal. Ambiguous cases are retained. Age and completed turns are insufficient to release reservations. Filesystem/platform capabilities determine safe cleanup coverage.

## Verification and release

Unit and integration tests, deterministic evaluation fixtures and clean adoption checks cover the portable core. Authenticated native probes exercise behavior under real Codex instructions and model bindings. Fixture success establishes the paths exercised. General reliability and model quality require repeated evidence. See [contributing checks](CONTRIBUTING.md) and [release operations](RELEASES.md).
