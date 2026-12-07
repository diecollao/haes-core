# Compatibility and boundaries

## Platform coverage

The Python installer uses the standard library and platform-neutral paths and atomic replacement. The router currently requires Node.js 22.13 or newer for its built-in SQLite support. Codex model aliases, reasoning efforts, native App Server behavior and subagent bindings depend on the installed client/account. Runtime capabilities are detected/declared separately; the installer does not create an unavailable binding.

CI covers the installer, router and extracted package on Windows, Linux and macOS, including real local MCP stdio. The hosted matrix skips the native Codex App Server check. Run native probes separately with a compatible client and use an authorized account for model execution. Live process-handle checks for worktree safety are Windows-specific. The router preserves worktrees with unknown process activity.

## Personal configuration boundary

The source repository contains generic policy and templates. Installation state, router histories, Codex model/authentication, profiles, local MCPs/hooks, private overrides and backups stay outside the repository in Codex home. The package does not export conversations, credentials, telemetry, personal memory, or machine-specific paths. Installation and cleanup do not transmit remote memory; integrations remain explicitly opt-in.

Existing or third-party repositories use global HAES behavior without automatic file injection. Knowledge bootstrap defaults to read-only planning. A write requires the repository owner's confirmation, an explicit approved scope, and a current inventory-bound selection.

## Enforcement limits

Automatic workflow selection relies on Codex following global/project instructions. The installer makes HAES globally available, but cannot deterministically force an instruction-driven agent decision on every runtime. Router contracts enforce only actions and evidence submitted to the router. A successful push does not expose a verified generic Codex event, so post-push cleanup remains a required delivery protocol step. Reviewer instruction alone does not impose OS-level read-only permissions.

## Integrity and updates

Installed release files and package inputs are SHA-256 checked. This detects drift, omissions and corruption; it is not publisher authentication or agent identity. An update does not silently rewrite user-edited managed files. Runtime state migrations require explicit versioned validation and preserve the original state; installation does not discard state.

Core package releases use semantic versioning. The installation manifest links the installed version to the verified package manifest digest. Never mutate an already published version; produce a new release for any content change.
