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
