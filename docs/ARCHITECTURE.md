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
