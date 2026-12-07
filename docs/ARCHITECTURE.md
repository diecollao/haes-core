# Architecture

HAES Core offers one shared engineering methodology with two explicit execution-control modes. The Principal keeps ownership of scope and acceptance in either mode. Codex and Claude Code adapters render the shared instructions and their supported native integrations from one local role configuration.

```mermaid
flowchart TD
  U[Developer] --> CLI[Shared haes CLI]
  CLI --> Cfg[Versioned local configuration]
  Cfg --> A[One workflow in payload/shared]
  A --> C[Codex adapter]
  A --> Cl[Claude Code adapter]
  C --> N[Native Codex]
  Cl --> CN[Native Claude Code]
  C --> M[Optional Managed router]
  Cl --> R[Read-only Managed router]
  N --> H[Local helper subset]
  H --> G[Knowledge graph and reviewed bootstrap]
  H --> W[Conservative Git worktree helper]
  M --> P[Contracts, DAG, reservations, evidence and ledger]
  R --> I[Router capability and selected inspection]
```

## One shared workflow

The canonical methodology lives under payload/shared. Runtime adapters render its common workflow and instructions, then add a small runtime-specific section describing available controls. Principal, Engineering Lead, Explorer, Implementer, Reviewer, Domain Specialist and Escalation are semantic roles. Their per-runtime model bindings and effort preferences live in one versioned, local configuration. Profiles provide editable defaults. The Principal inherits the active native session model; HAES does not switch it.

The Principal defines the observable scope and acceptance criteria, then reviews the candidate independently. The Engineering Lead plans dependencies and file ownership, integrates work and verifies documentation and checks. Native mode expresses the same workflow through cooperative context, native agent tools and ordinary artifacts. It can use runtime-supported delegation and a useful DAG, and it preserves the roles of Principal and Lead. Its scope, agent activity, DAG progress and review separation remain cooperative. It supplies no router-enforced contracts, reservations or lifecycle ledger.

## Native mode

New setup defaults to Native. The adapter installs shared instructions, role definitions and the helpers relevant to the selected runtime without registering an MCP server or starting task-router state.

The installed helper subset includes the read-only local knowledge graph, reviewed repository knowledge bootstrap and conservative Git worktree plan/apply helper. These tools work as local commands alongside the native session. Knowledge bootstrap requires a reviewed selection and explicit owner approval before writing the repository index. The worktree helper checks exact Git worktree registration, cleanliness, publication and integrated ancestry. Applying cleanup requires the reviewed plan fingerprint and an explicit inactivity assertion. Uncertain cases remain in place. Neither helper creates the Managed task ledger.

## Managed mode

Managed mode adds the existing task-router and its persistent records where the selected runtime has verified native evidence. Full Managed mode is supported for Codex when configured Lead and required role bindings meet the observed catalog and router policy. The router records supported contract transitions, DAG state, reservations, candidate digests, review and documentation evidence, telemetry and the existing publication-gated worktree lifecycle. Existing Codex Managed history and legacy installation metadata remain connected through migration and rollback.

If Codex lacks a concrete supported Lead binding, its Managed installation uses the restricted router surface instead of claiming full contract enforcement. Claude Managed remains read-only because the current native identity, provenance, child lifecycle and workspace activity readers use Codex evidence. It exposes capability reporting and selected inspection tools. It cannot mutate contracts, reserve agents, record candidate acceptance or run managed cleanup.

Native and Managed modes use the same methodology, role configuration and local helper tools. Managed adds router controls. A mode switch is an explicit CLI operation, such as `haes config --mode managed` or `haes config --mode native`. Version updates can specify a mode with `haes update --mode MODE`. The installer presents a plan before applying the reversible scoped configuration. It records installed resources, keeps rollback data, preserves unrelated settings and retains the prior router state. A mode change does not initialize, rewrite or delete repository knowledge beyond the separately reviewed bootstrap operation.

## Shared router and runtime boundaries

The router remains the single control plane for its verified runtime evidence. It does not gain capabilities by rendering role files or by changing its runtime label. Legacy Codex catalogs without a configured HAES role policy retain the existing Codex model floor. Configured Lead and escalation bindings are validated against the available catalog. Request authorization and native identity checks remain separate from model routing.

Native permission, authentication, subscription, sandbox and organization settings stay with the coding runtime. HAES does not change them. A runtime's native workspace isolation can help separate changes, but reported agent identities and lifecycle events are only verified when the adapter can observe and validate that runtime's evidence.

The Codex and Claude Code marketplaces expose the same discovery-only setup skill. It directs users to the single CLI and does not install competing skills, hooks, agents or router registrations. The Python CLI is the command implementation; the npm launcher invokes that CLI, and the existing versioned ZIP remains the offline distribution.

## Knowledge, adoption and releases

The local knowledge graph reads linked repository Markdown and optional metadata on demand. Native and Managed modes can use the graph and reviewed bootstrap. Repository adoption and changes to shared project knowledge remain separately scoped and owner-authorized. Model preferences, installation state, transactions, backups and task records stay local and outside the shared repository.

Release packaging extends the existing deterministic package manifest and ZIP construction. npm and marketplace publication remain distinct external release actions. A package manifest, fixture replay or generated native configuration verifies only its stated packaging or deterministic behavior. It does not prove live model quality, account-wide availability or unexercised runtime behavior.

## Evaluation evidence

The optional-mode fixture replay executes the same deterministic synthetic cases against a scripted Native procedure and the existing Managed D topology. On this candidate it records 11 cases per mode, 10 accepted in each, one injected defect caught in each, and one cooperative recovery case recovered in each. Managed records 90 coordination operations across its 11 cases. Native records none by construction. The replay reports 0.42 ms versus 1.00 ms aggregate local JavaScript time and 167 versus 1,326 mean serialized context bytes. Those are harness measurements, not model latency, token counts, actual context usage or a quality comparison. Native recovery is a scripted cooperative assumption; real native runtime evaluation remains unmeasured. [Optional-mode harness](../router/scripts/eval/optional-mode-pilot.mjs) · [Fixture checks](../router/test/optional-mode-eval.test.mjs)

A separate Managed protocol probe exercised five guards against synthetic state. It observed four guarded rejections and quarantined one ambiguous reservation recovery. The corresponding Native entries are only a checklist with assumed outcomes. No Native agent was asked to perform the checks. These results verify only the exercised Managed call paths and provide no live runtime comparison. [Managed probe](../router/scripts/eval/managed-protocol-probe.mjs) · [Probe checks](../router/test/managed-protocol-probe.test.mjs)

## Decisions

[Cross-runtime distribution](decisions/cross-runtime-distribution.md) records the shared adapter boundary. [Optional execution control](decisions/optional-execution-control.md) records the Native default and the narrower guarantees of Managed execution.
