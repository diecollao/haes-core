# Agent system improvement runbook

1. Verify the Codex and router runtime versions and the scope of available execution evidence.
2. Start with small aggregate samples. Correlate native thread/turn identities and child tasks where observed. Separate retries, interruptions, compactions, reviews and absent telemetry. Do not store prompts, source, credentials or sensitive tool arguments.
3. State a falsifiable hypothesis, contradictory evidence and the observation that would invalidate it. Keep cached input volume separate from billed cost.
4. Reproduce failures with deterministic fixtures before proposing a change. Compare A/B/C/D with identical acceptance oracles, task wording and resource limits. Treat native trials as separate evidence and include refusals and failed attempts.
5. Report correctness, escaped defects, scope, integration, latency, coordination, usage, intervention and recovery only when measured. Recommend a reversible change and an explicit promotion criterion.
6. Preserve recurring, verified knowledge in the existing source of truth. Add regression tests for reproduced failures. Material policy promotion requires authorization and proportional evidence; research or a synthetic result never changes production policy by itself.

For the bundled deterministic pilot and local aggregate trace helper, follow the installed task-router `docs/evaluation.md`.
