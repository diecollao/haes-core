---
name: haes-discovery
description: Find HAES Core setup, runtime support, and lifecycle commands for Codex or Claude Code. Use when a developer asks how to install, configure, update, inspect, or remove HAES Core.
---

# HAES Core setup

HAES Core provides one engineering workflow with native Codex and Claude Code configuration. New installations start in Native mode. Managed mode optionally installs the local task-router. Use the `haes` command when it is installed.

- `haes setup` detects supported runtimes and guides installation.
- `haes status` reports the selected runtime integration and installation state.
- `haes config` opens the canonical HAES role and preset configuration.
- `haes update` updates the installed version.
- `haes rollback` restores the previous managed integration.
- `haes uninstall` removes HAES-managed files after checking them for independent edits.

Check `haes --help` and `haes doctor` when commands or runtime support differ by installed version. Do not invent a model list or claim runtime evidence that `haes status` does not report.

Install the runtime's native plugin only to find HAES Core and its shared CLI. The plugin does not install the task router, model bindings, or runtime configuration. Let the CLI own native agents, skills, hooks, and MCP registration so installing both distribution paths does not duplicate them.

Use repository-scoped setup only after identifying the intended repository. Use global setup only when the developer selects that scope. Ask them to review the exact setup summary before applying configuration. Preserve runtime permissions and account settings.
