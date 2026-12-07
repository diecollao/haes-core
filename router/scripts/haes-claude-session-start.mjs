#!/usr/bin/env node

// Static, local context only. Never read prompt input, session logs or credentials.
process.stdout.write(
  "HAES Core Native mode is active. Use the current Claude session as Principal and native subagents for bounded work. No task-router MCP is configured in this mode. Native delegation, role adherence and review remain cooperative and do not provide deterministic lifecycle guarantees.\n",
);
