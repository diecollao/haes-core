# Runtime compatibility and evidence boundaries

Version 1.5.0 adds a Native distribution mode to the existing Managed mode. Evidence and enforcement depend on the selected runtime.

| Capability | Native | Managed Codex | Managed Claude Code |
|---|---|---|---|
| Installed components | Standalone agents, instructions, skills and the separately allowlisted standalone local tools. No router MCP registration or task-router ledger. | Standalone files plus the local task-router MCP. | Standalone files plus the local task-router MCP in read-only mode. |
| Engineering protocol | Shared protocol followed cooperatively by the host. Agent invocation and lifecycle are controlled by the runtime. | Shared contract, DAG, review, documentation and delivery records with native Codex evidence checks. | Shared capability status and selected inspections. Contract mutations, native authorization, reservation and cleanup remain unavailable. |
| Role preferences | Same canonical roles and per-runtime bindings as Managed. | Same canonical roles and per-runtime bindings as Native. | Same canonical roles and per-runtime bindings as Native. Model access depends on Claude account and organization. |
| Knowledge | Local knowledge graph and reviewed shared bootstrap tools. | Local knowledge graph and reviewed bootstrap. Codex keeps its repository adoption flow. | Local knowledge graph and reviewed bootstrap tools, without verified Claude authorization evidence. |
| Git worktree helper | CLI plans and applies removal of a clean, published linked worktree after an operator confirms inactivity. | Codex uses its existing worktree ledger and cleanup protocol. | The CLI can plan a cleanup. Applying Managed cleanup requires lifecycle evidence currently supported only by Codex. |

## Version and mode transitions

New 1.5.0 installs default to Native. An existing Managed 1.4.0 or legacy Codex Managed installation is detected and its mode is retained during migration/update unless a mode switch is requested. Use `haes update` for an older installed shared-CLI version; `haes setup` handles a new scope or the already-installed package version. To change an installed mode without changing the package version, use `haes config --mode native|managed`. When updating an older version, `haes update --mode native|managed` selects the target mode. `haes status --json` reports installed version, runtime, mode and router access for the selected scope.

Mode changes retain the role configuration and verified adoption artifacts. Review the path plan before applying. The plan identifies additions and removals for that mode. Managed-only resources are removed only after ownership and checksum checks succeed.

## Codex

The Codex App Server `model/list` observation used Codex CLI 0.171.0-alpha.13.2 on Windows during 1.4.0 work. Returned identifiers and reasoning levels describe that client/account at that time. They do not guarantee access for other clients or organizations. Select `--discover` to query the installed environment. If live discovery is unavailable, manually selected model availability remains unverified until exercised by that runtime.

Managed Codex preserves legacy routing for old catalogs. A custom HAES role policy enables a configured Lead model and effort only when its catalog binding is available. Principal identity remains tied to native session evidence and is not inferred from its selected model. Native Codex sandbox, MCP trust and user confirmation remain authoritative.

The 1.4.0 local Codex CLI query recognized the shared `haes-discovery` marketplace entry. This verifies local listing behavior, not plugin operation across every desktop surface or a fresh 1.5.0 run.

## Claude Code

The Claude adapter renders Claude instructions, standalone subagent definitions, a native MCP registration and SessionStart context hook. Its managed router instance reports read-only capabilities because the router evidence readers consume Codex history and lifecycle records. Claude Managed cannot satisfy router authorization, identity, reservation, closure or native activity checks through caller-reported Claude metadata.

During 1.4.0 work, Claude Code 2.1.337 on Windows validated the discovery plugin, listed the marketplace, and recognized the generated Managed MCP entry pending native approval. In a disposable 1.5.0 project, setup selected Native by default and Claude's `mcp list` reported no configured servers. Account-specific model access, Claude session provenance, nested delegation, agent closure and end-to-end workflow behavior remain unverified.

Claude's native permission rules, model access, organization controls, tool trust and sandbox are owned by Claude Code. HAES does not change them. A review agent's tool list is configuration guidance for the runtime. It is not an independently verified OS-level sandbox.

## Git and platform boundaries

The standalone worktree helper inspects Git remotes, refs, ancestry, managed paths and local metadata. Apply requires an operator-provided `--inactive` confirmation and the fingerprint of the inspected plan. It does not force removal. It cannot independently establish that every process is inactive on all platforms, and it stops on ambiguous or changed evidence. Codex managed worktree activity checks remain tied to their existing runtime integration.

The CI workflow runs the package and local protocol checks on Windows, Ubuntu and macOS. See the release page for the checks recorded for 1.5.0. Authenticated model quality, latency and cost comparisons remain open. [HAES Core 1.5.0 release evidence](https://github.com/diecollao/haes-core/releases/tag/v1.5.0)

## Configuration boundary

Both modes share one versioned local role configuration, profile set and CLI. Per-runtime bindings and presets are user preferences, not organization-wide model guarantees. Configuration import/export includes role preferences and excludes authentication and task state.

Global and repository scopes keep personal preferences, router state, journals and backups outside shared source control. Native security and permission settings remain in control of the chosen coding runtime. Neither mode creates an authentication session or changes required permissions.

## Reporting evidence

Separate deterministic fixtures, local runtime checks, hosted CI and authenticated native workflow evidence. Generated config proves rendering behavior only. Marketplace validation proves the marketplace path exercised only. Model listing proves a capability snapshot only. Do not claim a Claude managed workflow, cross-account model access, OS-wide inactivity or full cross-platform parity without the corresponding test.
