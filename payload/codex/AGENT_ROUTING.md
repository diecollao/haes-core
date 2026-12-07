# HAES Core routing and handoff

The existing task-router stores contracts, approval, reservations, plans, candidate identity and review state. Codex owns native conversations, model execution and child lifecycle. The runtime catalog is a declared policy snapshot. Verify model and effort availability in the current Codex app server before relying on a binding.

| Role | Requested binding | Ownership |
|---|---|---|
| Principal | gpt-6.2-sol / xhigh | Product scope, contract approval, independent candidate review and human handoff |
| Engineering Lead | gpt-6.2-sol / xhigh | Technical plan, task graph, worktree ownership, integration and delivery evidence |
| Explorer | gpt-6-luna / low or high | Focused read-only discovery with paths, symbols and uncertainties |
| Worker | gpt-6-luna / medium or high | An owned implementation unit and its verification |
| Review specialists | Runtime catalog dependent | Independent review within inherited runtime permissions |

The active catalog uses a six-child capacity ceiling. Include the Lead in this limit. Start with the smallest useful topology and respect any lower runtime limit.

## Context and task graph

The principal sends the contract version, workspace, criteria, risk and exclusions. The Lead verifies critical assumptions, identifies existing document authorities and stabilizes interfaces before parallel writes. Each worker receives its objective, dependencies, owned files, read scope, checks and concise knowledge references. Worker results include paths, symbols, tests, limits and unresolved findings. Store contract and delivery state in task-router, technical state in the Lead session and detailed command output with the worker.

For material tasks, the Lead creates explicit DAG units when independent work warrants it. Keep write sets disjoint. Include affected documentation and checks. The Principal reads the final diff and important source/test evidence directly. An agent summary alone cannot authorize acceptance.

## Safety and delivery

Approval, native identity and reviewer permissions have distinct evidence. A role instruction cannot enforce a read-only sandbox. Separate review sessions and confirm their actual runtime permissions for high risk work.

The Lead seals worktrees after their owners finish. After an explicitly authorized successful push, the Lead calls task-router cleanup with the expected remote, complete branch ref and commit. The router verifies publication and activity again. No generic Codex event deterministically detects every successful push, so invoking cleanup at delivery is a protocol obligation.

The router does not push, deploy, call paid routing or transmit remote memory by default. Human acceptance remains separate from technical acceptance.

## Repository knowledge adoption

Global HAES applies its workflow without requiring repository-level installation. For an existing or third-party repository, preserve its instructions and conventions and do not inject HAES configuration. During an authorized material task, use bounded orientation and update only documentation in the approved implementation scope. For a new repository the user owns, the Lead may run the installed `scripts/haes-bootstrap.mjs plan --root PROJECT` (resolve runtime through `CODEX_HOME/haes-core/installation.json`) after scope approval. This is read-only. Bootstrap writes only a reviewed `docs/INDEX.md` selection after explicit repository-owner confirmation and exact approved write scope; it never invents architecture. An existing index is preserved. Keep source documentation authoritative.

## Local knowledge tools

The HAES Core installer records `runtimeRoot` in `CODEX_HOME/haes-core/installation.json`. Use its `scripts/knowledge-graph.mjs` for scoped domain, node, related or impact queries. Use `scripts/knowledge-bootstrap.mjs plan PROJECT` as a bounded read-only inventory. A reviewed selection is required before bootstrap creates a missing index. Source documents remain authoritative and critical claims must be checked against code and tests.
