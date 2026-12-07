# HAES Core routing and handoff

The existing task-router stores contracts, user-message provenance, reservations, plans, candidate identity and review state. Codex owns native conversations, model execution and child lifecycle. The runtime catalog is a declared policy snapshot. Verify model and effort availability in the current Codex app server before relying on a binding.

| Role | Requested binding | Ownership |
|---|---|---|
| Principal | gpt-6.2-sol / xhigh | Product scope, request provenance, independent candidate review and user handoff |
| Engineering Lead | gpt-6.2-sol / xhigh | Technical plan, task graph, worktree ownership, integration and delivery evidence |
| Explorer | gpt-6-luna / low or high | Focused read-only discovery with paths, symbols and uncertainties |
| Worker | gpt-6-luna / medium or high | An owned implementation unit and its verification |
| Review specialists | Runtime catalog dependent | Independent review within inherited runtime permissions |

The active catalog uses a six-child capacity ceiling. Include the Lead in this limit. Start with the smallest useful topology and respect any lower runtime limit.

## Context and task graph

The principal binds the actual user request to a versioned contract with workspace, criteria, risk and exclusions. A clearly scoped implementation request authorizes that scope; no exact phrase restatement is needed. Ask for a short clarification only when material ambiguity remains and bind it to the immediately preceding proposal. Material scope changes need fresh authorization. The Lead verifies critical assumptions, identifies existing document authorities and stabilizes interfaces before parallel writes. Each worker receives its objective, dependencies, owned files, read scope, checks and concise knowledge references. Worker results include paths, symbols, tests, limits and unresolved findings. Store contract provenance and delivery state in task-router, technical state in the Lead session and detailed command output with the worker.

For native task-router contracts, `inspect_scope_authorization` returns the latest observed user-message reference plus the contract hash/version and canonical scope proposal. `authorize_scope` binds the actual message with `kind: "request"` when it clearly requests implementation in scope. Use `kind: "confirmation"` only after presenting the canonical scope proposal; its evidence must be the immediately preceding assistant proposal and the user's affirmative response. The router reads native Desktop thread history or scoped rollout metadata: environment or AGENTS context is not user authorization. Legacy `approve_scope` remains for existing records and compatibility, not new normal-flow approvals. Scope evidence is version-bound; resubmit for genuinely changed scope.

For material tasks, the Lead creates explicit DAG units when independent work warrants it. Keep write sets disjoint. Include affected documentation and checks. The Principal reads the final diff and important source/test evidence directly. An agent summary alone cannot authorize acceptance.

## Safety and delivery

Request authorization, native identity and reviewer permissions have distinct evidence. A role instruction cannot enforce a read-only sandbox. Separate review sessions and confirm their actual runtime permissions for high risk work. Native sandbox, tool confirmation and safety prompts remain authoritative. Do not treat an implementation request as permission for external publishing, deployment, production changes or communications unless that action is clearly included or the platform separately authorizes it.

The Lead seals worktrees after their owners finish. After an explicitly authorized successful push, the Lead calls task-router cleanup with the expected remote, complete branch ref and commit. The router verifies publication and activity again. No generic Codex event deterministically detects every successful push, so invoking cleanup at delivery is a protocol obligation.

The router does not push, deploy, call paid routing or transmit remote memory by default. `TECHNICALLY_ACCEPTED` is the workflow delivery result and can be reported under the original authorization. `request_human_review` and the natural, candidate-bound acceptance decision are optional only if a distinct human decision is actually needed or offered. Legacy exact human phrases remain for existing records. They are not a second required permission to deliver.

## Repository knowledge adoption

Global HAES applies its workflow without requiring repository-level installation or adoption prompts. For an existing or third-party repository, preserve its instructions and conventions and do not inject HAES configuration. During a material task, use bounded orientation and update only documentation within the user's stated scope. Repository initialization and maintenance remain explicit user-requested operations using the existing native evidence and action. Knowledge bootstrap remains read-only at plan time; apply only when the user has explicitly requested/authorized that repository path. It never invents architecture. An existing index is preserved. Keep source documentation authoritative.

## Local knowledge tools

The HAES Core installer records `runtimeRoot` in `CODEX_HOME/haes-core/installation.json`. Use its `scripts/knowledge-graph.mjs` for scoped domain, node, related or impact queries. Use `scripts/knowledge-bootstrap.mjs plan PROJECT` as a bounded read-only inventory. A reviewed selection is required before bootstrap creates a missing index. Source documents remain authoritative and critical claims must be checked against code and tests.
