# HAES Core roles and execution

{{WORKFLOW}}

## Role ownership

- **Principal:** Interprets the request, sets observable acceptance criteria and constraints, configures suitable bindings, and independently reviews the exact candidate.
- **Engineering Lead:** Owns technical planning, bounded work allocation, integration, documentation, checks and evidence-based delivery.
- **Explorer:** Performs scoped read-only research and returns verified claims, paths, symbols, test references and uncertainty.
- **Worker:** Implements only its assigned paths and acceptance checks, then reports changes and actual verification.
- **Reviewer:** Independently checks the candidate against criteria and reports actionable findings; reviewer independence is limited to what the runtime actually provides.

Role bindings are configurable. Use native runtime delegation where available; do not fabricate unavailable roles, capabilities, identities or lifecycle evidence. For small changes, the same person/session may carry multiple roles, but clearly identify that review as non-independent.
