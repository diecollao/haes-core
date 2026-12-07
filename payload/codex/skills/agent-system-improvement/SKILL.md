---
name: agent-system-improvement
description: Diagnose and improve the local Codex and task-router harness using execution evidence, reproducible comparative evaluations, and explicit promotion criteria. Use for HAES regressions, recurring coordination failures, and capability or routing reviews.
---

# Agent system improvement

1. Read the [local evaluation runbook](references/evaluation.md) and the relevant installed capability evidence. Verify the runtime version and the scope of observation before drawing inferences.
2. Select a small set of recent runs with a specific question. Inspect aggregate data first. Correlate root and child turns, clarify whether counts are per root or tree, and isolate interruption, retry, compaction, and review events. Keep code, prompts, credentials and tool arguments out of telemetry.
3. Identify a reproducible failure or avoidable overhead. State the likely cause, conflicting evidence, and what would invalidate the hypothesis. Cached input and billed cost are different measurements. Preserve absent observations as null.
4. Check primary research and the exact installed Codex surface when proposing an architectural change. Use deterministic fixtures to isolate correctness and recovery. Compare A through D on common acceptance oracles, bindings and fixtures when topology matters. Run small native trials under the existing authorized provider when needed. Record failed and inconclusive runs as such.
5. Report the effect on correctness, escaped defects, coordination, latency, usage and recovery. Recommend the smallest evidence-backed change, its promotion criterion, and rollback. Add a regression for a reproduced failure when the change is authorized.

## Repository knowledge health

- Investigate concrete repeated rediscovery, a changed component, or a reported contradiction. Start from the existing knowledge index and review the touched nodes and linked source/tests. On adopted projects use the graph’s `impact` and `validate`; use bounded bootstrap inventory for duplicate or unlinked candidates. Compare relevant document growth and relationships against the Git base when available.
- Distinguish broken links, stale claims, missing invariant/test links, undocumented decisions and actual contradictions. Verify findings in code, tests, schemas or accepted ADRs. Treat unknown history and uncovered behavior explicitly.
- Update the existing authority in authorized scope. For a navigation change, replay the common-task index/graph pilot and use misleading-doc controls before recommending adoption.

Keep reviews and telemetry local. Material policy changes require proportional authorization and verification. A study or a synthetic improvement alone does not establish production readiness.
