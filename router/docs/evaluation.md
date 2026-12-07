# HAES evaluation pilot

Run `node scripts/eval/pilot.mjs` to emit the deterministic A/B/C/D comparison. Run `node --test test/evaluation.test.mjs` for acceptance oracle, retry, topology and metric regressions. These scripts use local synthetic fixtures and make no model or network requests.

Ten synthetic categories cover localized bugs, ordinary features, cross-component work, frontend state, authorization, concurrent updates, payment retries, migration, adapter integration and worker interruption. Each topology receives the same cases and oracle. Injected defects are rejected; interrupted work recovers within the configured retry budget; exhausted recovery is rejected. Logical ticks model scheduler steps only. Model quality, provider latency, token usage and cost are unknown.

| Topology | Principal | Lead | Exploration | Execution |
|---|---|---|---|---|
| A | Sol xhigh | — | Principal | Sequential |
| B | Sol xhigh | Sol xhigh | Lead | Sequential |
| C | Sol xhigh | Sol xhigh | Two Luna units | Sequential |
| D | Sol xhigh | Sol xhigh | Two Luna units | Independent Luna DAG units |

This is a deterministic harness, not evidence that one topology is superior in production. Native trials require the same pinned workspace, prompt, acceptance oracle, resource budget and independent checks. Record failed attempts, requested and observed bindings separately, and leave unavailable metrics null.

`python scripts/eval/summarize-trace.py --thread <id> --turn <id>` reads native SQLite and JSONL evidence locally in read-only mode and emits aggregate counts only. It omits prompts, source, tool arguments and credentials. Raw and projected tool counters describe different instrumentation layers.

Future experiments should target reproducible coordination or quality failures, compare against the same baseline, and preserve reversibility. Do not promote routing policy from literature or synthetic results alone.

## Optional-mode pilot (deterministic replay)

Run `node scripts/eval/optional-mode-pilot.mjs` from `router` and `node --test test/optional-mode-eval.test.mjs` for its report checks. This pilot pairs every existing synthetic fixture with the direct Native procedure and the existing Managed D topology, using the same implementation fixture and acceptance oracle. It also injects one candidate defect for review and replays the existing worker-loss case. It does not create a second scheduler.

The current harness outputs observed local JavaScript replay wall time, serialized context bytes, oracle correctness, injected-defect review detection, retry/recovery outcome, coordination operation counts, and scripted human-intervention counts. Values are available per case and as totals/means. Wall time excludes model/runtime, tools, I/O and human delay. Context bytes are only a payload-size proxy: they are not tokens or actual context-window consumption. The Native procedure is a scripted direct-method baseline and cooperative recovery assumption, not an execution by Codex or Claude. Managed uses the existing deterministic D replay, not a live MCP session. Human interventions are zero because cases are preauthorized; this says nothing about observed user behavior. Actual model tokens, provider latency, live correctness/review quality, and real intervention rates remain null/unmeasured.

### Pilot interpretation and value threshold

The deterministic replay can verify the common oracle, injected-defect gate and one interruption/retry path. It cannot establish that Managed improves live engineering outcomes. Coordination operations and context bytes are implementation costs in this replay, while replay milliseconds are harness runtime only. For these fixtures, Native is the lower-control baseline; any apparent parity in correctness or recovery is scripted and is not evidence of behavioral parity between real agents.

One local run on 2026-12-07 produced 10/11 accepted outcomes for each mode (the eleventh case was the intentionally defective candidate, rejected in both), caught the injected defect in 1/1 cases per mode, and recovered from 1/1 scripted worker-loss case per mode. Native replay recorded 0 coordination operations, 0.256 ms total replay time and 166.5 mean context bytes; Managed recorded 90 operations, 0.688 ms and 1,326.2 mean context bytes. Both reported zero scripted human interventions. These small timings are noisy harness measurements, and the procedures/outputs are deterministic fixture simulations; the ratios must not be read as product latency, real context consumption, Native recovery capability, or evidence of Managed's relative correctness.

### Managed guard probe

Run `node --test test/managed-protocol-probe.test.mjs` to exercise five actual Managed guard paths against synthetic state: overlapping DAG writers, candidate drift, implementer self-review, failed review evidence, and ambiguous `not_found` reservation recovery. It invokes the compiled `analyzePlan`, candidate identity and `RouterEngine` APIs. The only filesystem mutations are temporary synthetic Git repositories and temporary engine stores, removed by test cleanup. The paired Native checklist specifies the same check and stop/quarantine decisions as cooperative actions. It was not executed by an agent and does not show whether Native agents follow or bypass it.

In one run, all four invalid work/review conditions were rejected and the ambiguous reservation was quarantined. Observed Managed probe wall time was 3,935 ms, including temporary Git setup and RouterEngine persistence; serialized Managed guard-call inputs totaled 2,885 bytes. The corresponding Native checklist text and assumed outcomes serialized to 799 bytes. These are harness and payload-size observations only: they exclude real model/runtime time and do not represent context-window tokens. Managed guard-call inputs include protocol fields beyond checklist text, so the byte totals are not an apples-to-apples context comparison. No real Native action or model call occurred.

Treat Managed's additional control plane as empirically justified only when matched live trials show a material improvement on a control-sensitive task (for example, fewer escaped defects, successful recovery where Native loses state, or fewer human interventions) that repeats across tasks, while reporting added coordination, latency and context cost. Before claiming such value, require at least two independent repetitions per task/mode, identical pinned scope/oracle/resource limits, independent review, and recorded runtime/model bindings and actual usage/latency when available. A value claim should identify the observed task class and metric; there is no universal break-even implied by this pilot. If the measured benefit does not exceed its observed coordination and delay costs for the target workload, keep Native as the default. No authenticated Native or live Managed candidate execution was performed for this pilot.
