"use strict";

// This local opt-in is declared authorization, not an authenticated user identity.
const readline = require("node:readline");

function isAuthorized(operation, env = process.env, now = Date.now()) {
  const expiresAt = Date.parse(env.HAES_SUPERMEMORY_EXPIRES_AT || "");
  const operations = (env.HAES_SUPERMEMORY_OPERATIONS || "").split(",").map(value => value.trim());
  return env.HAES_SUPERMEMORY_REMOTE === "authorized"
    && Number.isFinite(expiresAt)
    && expiresAt > now
    && expiresAt <= now + 8 * 60 * 60 * 1000
    && operations.includes(operation);
}

function enforce(operation) {
  if (isAuthorized(operation)) return;
  if (operation === "mcp") {
    const lines = readline.createInterface({ input: process.stdin });
    lines.on("line", line => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.id === undefined || message.id === null) return;
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0", id: message.id,
        error: { code: -32003, message: "Remote memory is disabled. Explicit scoped authorization is required." }
      }) + "\n");
    });
  } else if (operation === "approval") {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "Remote memory requires explicit scoped authorization."
    } }));
    process.exit(0);
  } else {
    if (operation === "status") console.log("Supermemory remote access is disabled by local HAES policy.");
    process.exit(0);
  }
  // Prevent the bundled MCP proxy from loading credentials or forwarding requests.
  return false;
}

module.exports = { enforce, isAuthorized };
