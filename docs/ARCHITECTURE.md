# Architecture

```mermaid
flowchart LR
  U[Developer] --> P[Codex principal Sol xhigh]
  P -->|scope approval| R[Existing local task-router]
  P -->|approved handoff| L[Engineering Lead Sol xhigh]
  L --> E[Luna explorer]
  L --> W[Luna worker]
  W --> L
  L -->|candidate and documentation gate| P
  P -->|independent checks| T[Technical acceptance]
  T --> H[Human acceptance]
```

Codex owns model execution, threads, agent lifecycle and user authentication. Task-router owns local contractual records, reservations, candidate digests, delivery gates, evaluations and the managed worktree ledger. HAES Core packages the existing router and instruction/skill entrypoints, rather than introducing a separate orchestrator.

The principal handles conversation, product scope, explicit scope approval, quality acceptance and human handoff. The Lead owns technical exploration, dependency graph, worker scope, integration, documentation and delivery evidence. Workers receive bounded read/write scopes and return paths, symbols, checks, uncertainties and contradictions.

Knowledge stays in repository documents and tests. A local deterministic graph reads linked Markdown and opt-in metadata. It is generated on demand, with no remote index.

The DAG validates dependencies and rejects overlapping ownership for units that can run in parallel. The router records reservations before spawn, binds reported native references and retains ambiguous slots. The worktree ledger separately tracks Git checkout ownership and publication evidence. [DAG checks](../router/test/dag.test.mjs) · [Reservation checks](../router/test/lifecycle.test.mjs) · [Worktree checks](../router/test/worktree-lifecycle.test.mjs)

The Lead's delivery and the Principal's review bind tests and documentation evidence to the candidate digest. A blocked documentation gate or a different candidate prevents technical acceptance. Human acceptance is recorded separately from technical review. [Candidate acceptance checks](../router/test/haes.test.mjs)

Repository adoption uses the installed CLI, its release asset catalog and a local transaction journal. The CLI can publish an exact uncommitted adoption baseline after a native approval. The task router may use that baseline for the separate feature contract after verifying its journal, Git identity, observed approval and candidate. See the [adoption decision](decisions/repository-adoption.md).
