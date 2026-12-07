# Optional execution control

**Status:** Accepted for the Native-default release candidate

## Context

HAES can provide one canonical engineering methodology across runtimes with different capabilities. The Managed task-router adds persistent contracts, dependency state, reservations, evidence and cleanup controls. Those controls require runtime evidence and local state. Codex has verified integrations for the existing contract and worktree paths. Claude Code's native identity, user-message provenance, child lifecycle and workspace activity are not validated by the current router readers.

Native work can still follow the same Principal, Lead, bounded-work and independent-review methodology through ordinary runtime context. That coordination is cooperative. It must not be described as router-enforced.

## Decision

Use one workflow source under payload/shared. Both adapters render it and add only runtime and mode boundaries. Keep model choices in canonical local configuration and semantic roles independent from provider IDs. New installation defaults to Native mode.

Native installs the shared role instructions and local graph, reviewed bootstrap and conservative Git worktree helpers. It does not register a router MCP server or create a task-router ledger. Native role usage, scope control, DAG progress, interruption recovery and review independence remain cooperative behaviors of the coding runtime.

Managed adds the existing task-router when selected explicitly. Full Managed execution is limited to configured, supported Codex bindings and the evidence readers already verified for Codex. Reduced Codex binding configuration exposes a reduced router mode. Claude Managed remains read-only until its native identity, provenance, lifecycle and workspace evidence can be validated. An adapter must not supply Codex-shaped synthetic evidence for another runtime.

Mode changes use the shared CLI's scoped plan, ownership records and recoverable installation transaction. The installer stores selected mode and runtime, preserves prior Codex history and legacy metadata, and retains rollback state. A user explicitly selects the new mode. No global setting or runtime permission policy changes implicitly.

## Alternatives

- Making Managed mandatory would impose router state and lifecycle assumptions on runtimes that cannot satisfy its native evidence requirements.
- Calling Native and Managed equivalent would imply deterministic guarantees that Native coordination does not provide.
- Duplicating the methodology per adapter would allow the supported workflow to drift.
- Using Codex evidence readers for Claude would misstate the source and trust of identity, authorization and lifecycle evidence.

## Consequences

The same engineering method and semantic roles work in either mode. Native uses built-in agent tools and local helper commands without task-router state. Users can select Managed controls where verified.

Native reduces persistent ledger use but provides no deterministic workflow enforcement. Managed stores local records and provides only the checks its runtime integration actually verifies. Claude remains limited to shared read-only router inspection. A future expansion of Managed support requires native evidence tests and explicit updates to the capability and compatibility documentation.

## Evaluation evidence

The optional-mode deterministic fixture replay runs 11 matched cases per mode. Both scripted procedures accept 10 cases, catch the one injected defect and recover the one interrupted fixture. Managed records coordination operations; Native is defined with none. Fixture recovery for Native is a cooperative script assumption. Local replay time and serialized context size exclude provider execution, actual model usage, tool latency and human intervention. The harness does not establish real-world quality or efficiency, and no live Native model comparison has been run.

A separate Managed probe invokes five guards against synthetic state. It observes four expected rejections and quarantines one ambiguous reservation recovery. Its Native checklist contains assumed outcomes only; no Native agent performs those checks. No native model comparison was performed.

## References

- [Shared architecture](../ARCHITECTURE.md)
- [Shared workflow](../../payload/shared/workflow.md) and [mode renderer](../../haes_cli/workflow.py)
- [Runtime mode renderer](../../haes_cli/codex.py) and [scoped installer](../../haes_cli/installation.py)
- [Managed and reduced MCP modes](../../router/src/index.ts)
- [Standalone worktree helper](../../router/scripts/haes-native-worktree.mjs)
- [Deterministic mode replay](../../router/scripts/eval/optional-mode-pilot.mjs) and [checks](../../router/test/optional-mode-eval.test.mjs)
- [Prior cross-runtime decision](cross-runtime-distribution.md)
