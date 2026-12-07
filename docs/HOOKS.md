# Hook and memory policy

The portable distribution uses global instructions for workflow selection. The router binds authorization to native user-message metadata and can distinguish user-authored messages from injected project/environment context; it does not require an extra hook or a user-entered approval code. Git worktree cleanup is invoked through the authorized post-push delivery protocol. Ordinary model use and these operations require no extra hook configuration. Native Codex permissions and confirmations remain in force.

Existing user-owned hooks and adapters remain in the local Codex home during a managed migration. For an opted-in Supermemory integration, the [portable guard](../payload/codex/supermemory/remote-memory-guard.cjs) controls egress for the local adapter. Its authorization scope includes operations and an expiry of at most eight hours. The guard receives authorization metadata through the process environment. The adapter and any credentials remain local to the developer. A fresh HAES installation adds no memory connector.

Hook declarations, matchers, approval, and runtime event semantics depend on native Codex. Keep machine-local commands outside this project. Treat hook declarations and delivered runtime events as separate evidence. [Codex hooks](https://learn.chatgpt.com/docs/hooks)
