# Cross-runtime distribution and evidence boundaries

**Status:** Accepted for the version 1.4.0 release candidate

## Context

Version 1.3.0 ships a Codex-focused Python installer, a shared local TypeScript task router and Codex-specific policy and state readers. The routing policy fixes material work to Sol 6.2/xhigh when a catalog has no HAES role policy. router/src/index.ts requires Codex home in HAES mode. Native authorization and closure are read from Codex history and App Server state.

Claude Code provides distinct native configuration, plugin, subagent and hook formats. Creating those files does not provide the router with verified Claude request provenance, child lifecycle, or workspace activity. Reusing Codex storage as a substitute would make the evidence inaccurate. Turning off the router's HAES checks would discard contractual assurance.

## Decision

Keep the existing task router, state and release pipeline as the shared control plane. Add one Python CLI with native adapters and a single versioned local configuration. Generate runtime-specific files from canonical semantic role definitions. The npm command launches that same CLI, and the verified offline ZIP remains supported.

Keep version 1.3.0 Codex routing behavior for catalogs without a configured HAES role policy. A declared Lead or escalation binding is validated against the runtime catalog before it affects routing. The Principal inherits the developer's currently selected native session model. Model selection never replaces user-message authorization or native identity checks.

Claude Code renders supported native agents, instructions, skills, MCP registration and lifecycle hooks. Until Claude-native evidence readers are implemented and verified, its shared router instance is reduced to read-only capability and inspection tools. Claude installation must not claim full workflow parity, native provenance or verified worktree cleanup.

Both runtime marketplaces expose one discovery-only setup skill. Installation state, user preferences, task records, journals and backups remain local and outside shared repositories. All updates, reconfiguration, rollback and removal operate on checksummed, explicitly managed resources and retain conflicts for review. Existing transaction and release mechanisms are extended rather than replaced.

## Alternatives

- Duplicating the router for Claude would duplicate contract and policy behavior and split task state.
- Mapping Claude paths to Codex home would misrepresent native identity and agent lifecycle evidence.
- Disabling HAES gates for Claude would allow caller-reported activity to satisfy checks intended to require native evidence.
- Publishing two separately authored plugin implementations would duplicate installation behavior and risk duplicate MCP, skills, hooks and agents.

## Consequences

There is one configuration and command surface with per-runtime bindings. Existing Codex users retain legacy routing unless they configure a new Lead policy. The shared router can report the active runtime mode without claiming live model discovery.

Claude can use native agent definitions and access shared read-only inspection while full contractual orchestration remains unavailable. Native marketplace validation is runtime-specific. A successful package validation or installation is not evidence of execution.

The package and installation transaction must retain ownership at file or managed-section granularity, verify checksums, serialize concurrent changes and recover interrupted writes without overwriting later user edits. Security-sensitive runtime defaults stay under native runtime control.

## References

- [Architecture](../ARCHITECTURE.md) and [compatibility](../COMPATIBILITY.md)
- [Router startup and capability registration](../../router/src/index.ts)
- [Model policy](../../router/src/policy.ts) and [catalog schema](../../router/src/schema.ts)
- [Installer and deterministic package builder](../../install.py), [manifest builder](../../build_manifest.py), [release rules](../RELEASES.md)
- [Claude Code subagent documentation](https://code.claude.com/docs/en/sub-agents)
- [Claude Code plugin documentation](https://code.claude.com/docs/en/plugins/manifest-reference)
- [Codex plugin packaging documentation](https://developers.openai.com/plugins/build/plugins)
