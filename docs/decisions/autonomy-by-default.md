# User authorization and workflow transitions

Status — accepted

## Context

HAES previously required an exact router-generated scope phrase after an implementation request, and a separate exact human decision before delivery. In an uninitialized repository, material work also paused for one of three repository-adoption choices before asking for feature scope approval. These gates made internal workflow transitions depend on repeated user turns even when the task request already clearly specified the requested implementation.

The previous engineering skill and global `AGENTS.md` required an extra scope reply. The skill also requested a separate human delivery phrase. `router/src/engine.ts` enforced the phrases and state transitions, and `router/src/approval.ts` matched the complete user message. Combining an approval with other text or formatting changed that comparison. `router/scripts/haes-repository.mjs` offered adoption choices for `NOT_INITIALIZED`. The adoption and maintenance operations retain their explicit authorization requirements.

## Decision

1. A clear implementation request authorizes work within its stated scope. Bind the actual observed user-message reference to the immutable contract identity and store metadata references in the ledger. A short confirmation addresses material ambiguity and must follow the relevant user-visible assistant proposal. Obtain fresh authorization for material scope changes and continue within the existing authorization through technical phases and corrections.
2. Technical acceptance follows independent candidate, documentation and specialist checks. It completes the normal HAES workflow and supports delivery under the original authorization. Record optional human acceptance or rejection only after observing a separate user decision about that candidate.
3. Global HAES applies in unadopted repositories. Do not present an adoption choice during ordinary feature work. Repository init and maintenance remain opt-in and must use the existing native provenance and explicit action for that repository operation. Preserve existing project instructions and do not silently adopt or rewrite a repository.
4. This workflow policy grants no additional OS, tool, account or service permissions. Native Codex sandbox and approval controls remain authoritative. Consequential external actions need clear authorization from the user or the platform's required confirmation; never infer publishing, deployment, production mutation or communications from a feature request.
5. Keep the Principal's independent review, the Engineering Lead ownership and launch hierarchy, bounded worker scope, reviewer independence and correction loop. Keep the technical acceptance decision distinct from optional human acceptance.

## Evidence and audit

`inspect_scope_authorization` returns the latest native user-message reference, contract identity and canonical proposal. `authorize_scope` records either the direct request or a confirmation bound to the preceding user-visible proposal. The message reader uses typed Desktop history or rollout metadata and excludes environment and `AGENTS.md` context. The authorization check verifies freshness and binds evidence to the contract version. Legacy exact-phrase operations remain available for compatibility. Codex enforces configured sandbox and tool approval policies independently of these records. [Codex as a platform](https://developers.openai.com/blog/codex-as-a-platform)

HAES trusts the local Desktop or rollout storage and the registered evaluator binding. The router verifies message provenance and applies a conservative lexical guard to direct requests. The Principal interprets scope, exclusions and conditions in the full conversation. Clear permission for consequential actions and all required platform checks are separate from the local implementation record.

The deterministic authorization fixture compared the same ordinary work with both workflows. The prior workflow used two additional user replies for exact scope approval and a human delivery decision. Natural authorization followed by independent technical acceptance used zero. The fixture exercises local workflow transitions. Its measurements cover neither model quality nor observed mobile behavior. See the [authorization regression tests](../../router/test/natural-authorization.test.mjs).

## Alternatives and consequences

- Retaining exact phrase gates for every feature would preserve redundant user turns and confuse authorization with workflow phase; rejected.
- Removing all authorization provenance would make the scope boundary and later audit ambiguous; rejected. Bind user-originated evidence and contract version instead.
- Automatically adopting project files during global feature work would cross repository ownership boundaries; rejected. Keep adoption an explicit operation.
- Making technical review the only gate without independent inspection would weaken candidate integrity; rejected. Preserve principal review, required checks and documentation gate.
- Treating a role prompt or local ledger as a replacement for native platform controls would overstate enforcement; rejected. Preserve configured Codex permissions and native confirmation behavior.

## References

- [Operating specification](../SPECIFICATION.md)
- [Architecture](../ARCHITECTURE.md)
- [Repository adoption](../ADOPTION.md)
- [Global workflow instructions](../../payload/codex/AGENTS.md)
- [Decision-driven engineering skill](../../payload/codex/skills/decision-driven-engineering/SKILL.md)
- [Task-router source](../../router/src/engine.ts)
- [Native message metadata reader](../../router/src/native-messages.ts)
- [Natural scope authorization](../../router/src/natural-authorization.ts)
- [Evaluation protocol](../../router/docs/evaluation.md)
- [Codex as a platform](https://developers.openai.com/blog/codex-as-a-platform)
- [Agent approvals and security](https://learn.chatgpt.com/codex/agent-approvals-security)
- [Sandboxing](https://learn.chatgpt.com/codex/sandboxing)
