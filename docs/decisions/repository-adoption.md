# Repository adoption and feature scope

Status — accepted

[User authorization and workflow transitions](autonomy-by-default.md) supersedes the original default to ask about adoption and feature approval before ordinary work. This decision remains the source for repository operations, verified adoption receipts and maintenance.

## Context

Global HAES installation serves fresh Codex sessions while existing repositories have their own instructions and conventions. Adopting versioned project artifacts requires repository authorization. The original feature must still get separate user approval. The router's clean Git base check would otherwise reject the files just created by authorized adoption.

## Decision

Use the installed repository CLI for read-only detection, explicit maintenance, and the choice to adopt, defer inside a native thread, or opt out by Git common-directory identity. Store decisions, completed transactions and rollback preimages outside Git. Keep only the versioned project manifest, scoped quality configuration and named native assets in the project, with a reviewed index when separately approved.

When observed native adoption starts from a clean checkout, the router may accept an explicitly pinned receipt for the exact post-adoption candidate. Verify the actual Git identity, canonical asset catalog, completed journal, original adoption reply, feature scope reply and unchanged baseline paths at delivery.

## Alternatives and consequences

- Installing project configuration during global setup would affect repositories before their owners decide. Global installation keeps no project write scope.
- Committing adoption automatically would make the approval check pass by changing Git history. A verified receipt keeps the adoption available for independent review in the same candidate.
- Accepting arbitrary dirty worktrees would let edits outside either approval enter the candidate. Receipt-backed approval applies only to known artifacts and the exact verified baseline in the same native thread.
- Requiring every update to have the older trusted asset catalog protects edited files. Releases that change asset bytes need to retain the previous verified catalog for an automatic upgrade.

## References

- [Repository adoption](../ADOPTION.md)
- [Architecture](../ARCHITECTURE.md)
- [Repository CLI](../../router/scripts/haes-repository.mjs)
- [Router baseline checks](../../router/src/adoption-baseline.ts)
