"""Claude Code adapter render and conflict tests."""
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from haes_cli import claude
from haes_cli import codex
from haes_cli.config import preset


class ClaudeAdapterTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.base = Path(self.temporary.name)
        self.home = self.base / "home"
        self.root = self.base / "project"
        self.runtime = self.home / "haes-core" / "releases" / "1.4.0" / "router"
        self.state = self.home / "haes-core" / "state"
        self.roles = {
            "principal": {"mode": "inherited"},
            "lead": {"mode": "fixed", "model": "claude-sonnet-test", "effort": "high"},
            "explorer": {"mode": "adaptive", "effort": "low"},
            "reviewer": {"mode": "adaptive"},
        }

    def tearDown(self):
        self.temporary.cleanup()

    def _render(self, root=None, mode="native"):
        return claude.render(home=self.home, root=root, runtime=self.runtime, state=self.state,
                             roles=self.roles, mode=mode)

    def test_capabilities_report_reduced_evidence(self):
        capabilities = claude.capabilities()
        self.assertFalse(capabilities["automaticScopeAuthorization"])
        self.assertFalse(capabilities["independentNativeLifecycleProof"])
        self.assertFalse(capabilities["modelDiscovery"])

    def test_role_validation_rejects_unknown_and_unsupported_effort(self):
        with self.assertRaisesRegex(ValueError, "Unknown HAES roles"):
            claude.validate_roles({"worker": {"mode": "fixed", "model": "claude-sonnet"}})
        with self.assertRaisesRegex(ValueError, "does not support effort"):
            claude.validate_roles({"lead": {"mode": "adaptive", "effort": "ultra"}})
        with self.assertRaisesRegex(ValueError, "requires a model"):
            claude.validate_roles({"lead": {"mode": "fixed"}})

    def test_project_render_merges_mcp_hooks_and_existing_instructions(self):
        self.root.mkdir(parents=True)
        (self.root / ".mcp.json").write_text(json.dumps({"mcpServers": {"existing": {"command": "other"}}}))
        (self.root / ".claude").mkdir()
        (self.root / ".claude" / "settings.json").write_text(json.dumps({"permissions": {"deny": ["Bash"]}}))
        (self.root / "CLAUDE.local.md").write_text("Project-specific note.\n")

        outputs = self._render(self.root, mode="managed")
        mcp = json.loads(outputs[self.root / ".mcp.json"])
        settings = json.loads(outputs[self.root / ".claude" / "settings.json"])
        instructions = outputs[self.root / "CLAUDE.local.md"].decode()

        self.assertIn("existing", mcp["mcpServers"])
        router_env = mcp["mcpServers"]["haes-task-router"]["env"]
        self.assertEqual(router_env["TASK_ROUTER_RUNTIME"], "claude")
        self.assertEqual(router_env["TASK_ROUTER_REQUIRE_HAES"], "1")
        self.assertEqual(router_env["TASK_ROUTER_LIVE_ENABLED"], "0")
        self.assertEqual(router_env["TASK_ROUTER_BILLING_APPROVED"], "0")
        self.assertEqual(settings["permissions"]["deny"], ["Bash"])
        self.assertEqual(len(settings["hooks"]["SessionStart"]), 1)
        self.assertTrue(claude.is_managed_session_hook(settings["hooks"]["SessionStart"][0]))
        self.assertIn("Project-specific note.", instructions)
        self.assertIn("cannot validate Claude Code user-message provenance", instructions)
        self.assertNotIn("permissionMode", instructions)
        self.assertIn(self.root / ".claude" / "agents" / "haes-lead.md", outputs)
        self.assertIn(self.root / ".claude" / "skills" / "haes-engineering" / "SKILL.md", outputs)
        self.assertIn(self.root / ".claude" / "haes-core" / "AGENTS.md", outputs)
        self.assertIn(self.root / ".claude" / "haes-core" / "AGENT_ROUTING.md", outputs)
        self.assertIn("tools: [Read, Grep, Glob]", outputs[self.root / ".claude" / "agents" / "haes-reviewer.md"].decode())

    def test_global_render_keeps_user_configuration(self):
        (self.home / ".claude").mkdir(parents=True)
        mcp_path = self.home / ".claude.json"
        mcp_path.write_text(json.dumps({"projects": {"/work": {"hasTrustDialogAccepted": True}},
                                        "mcpServers": {"existing": {"command": "keep"}}}))
        settings_path = self.home / ".claude" / "settings.json"
        settings_path.write_text(json.dumps({"model": "session-default", "permissions": {"allow": ["Read"]}}))
        instructions_path = self.home / ".claude" / "CLAUDE.md"
        instructions_path.write_text("User global instructions.\n")

        outputs = self._render(mode="managed")
        mcp = json.loads(outputs[mcp_path])
        settings = json.loads(outputs[settings_path])
        self.assertIn("projects", mcp)
        self.assertIn("existing", mcp["mcpServers"])
        self.assertEqual(settings["model"], "session-default")
        self.assertEqual(settings["permissions"]["allow"], ["Read"])
        self.assertIn("User global instructions.", outputs[instructions_path].decode())

    def test_existing_mcp_conflict_stops_render(self):
        self.root.mkdir(parents=True)
        for name in ("haes-task-router", "task_router", "task-router"):
            (self.root / ".mcp.json").write_text(json.dumps({"mcpServers": {name: {"command": "custom"}}}))
            with self.assertRaisesRegex(ValueError, "Existing Claude task-router"):
                self._render(self.root, mode="managed")

    def test_read_overlay_supports_planned_transaction_and_hook_owned_paths(self):
        planned = self._render(self.root, mode="managed")
        seen = set()

        def read(path):
            seen.add(path)
            if path not in planned:
                return None
            content = planned[path]
            if path == self.root / ".mcp.json":
                value = json.loads(content)
                del value["mcpServers"]["haes-task-router"]
                return (json.dumps(value) + "\n").encode()
            if path == self.root / ".claude" / "settings.json":
                value = json.loads(content)
                value["hooks"]["SessionStart"] = []
                return (json.dumps(value) + "\n").encode()
            if path == self.root / "CLAUDE.local.md":
                return b""
            return None

        second = claude.render(home=self.home, root=self.root, runtime=self.runtime,
                               state=self.state, roles=self.roles, read=read, mode="managed")
        self.assertEqual(second, planned)
        self.assertTrue(seen)
        self.assertIn(("hooks", "SessionStart"),
                      claude.owned_json(self.root / ".claude" / "settings.json", self.home, self.root))
        self.assertIn(("mcpServers", "haes-task-router"),
                      claude.owned_json(self.root / ".mcp.json", self.home, self.root))

    def test_managed_instruction_marker_drift_stops(self):
        self.root.mkdir(parents=True)
        path = self.root / "CLAUDE.local.md"
        path.write_text("<!-- BEGIN HAES Core managed instructions -->\nunfinished")
        with self.assertRaisesRegex(ValueError, "Conflicting HAES managed markers"):
            self._render(self.root, mode="managed")

    def test_native_mode_has_no_router_registration_or_catalog_dependency(self):
        self.root.mkdir(parents=True)
        existing_mcp = self.root / ".mcp.json"
        existing_mcp.write_text(json.dumps({"mcpServers": {"existing": {"command": "custom"}}}))
        outputs = self._render(self.root)
        self.assertNotIn(existing_mcp, outputs)
        self.assertNotIn(self.runtime / "config" / "runtime-catalog.json", outputs)
        instructions = outputs[self.root / "CLAUDE.local.md"].decode()
        self.assertIn("Execution mode: native.", instructions)
        self.assertIn("without a task-router MCP registration", instructions)
        self.assertNotIn(self.root / ".claude" / "settings.json", outputs)
        self.assertNotIn(self.root / ".claude.json", outputs)
        self.assertIn(self.root / ".claude" / "agents" / "haes-lead.md", outputs)
        skills = [path for path in outputs if "skills" in path.relative_to(self.root).parts]
        self.assertEqual(skills, [self.root / ".claude" / "skills" / "haes-engineering" / "SKILL.md"])
        self.assertNotIn(b"task-router", outputs[self.root / ".claude" / "agents" / "haes-lead.md"])
        self.assertIn(self.root / ".claude" / "haes-core" / "AGENTS.md", outputs)

    def test_native_default_and_invalid_mode(self):
        outputs = self._render(self.root)
        self.assertNotIn(self.root / ".mcp.json", outputs)
        self.assertIn(self.root / "CLAUDE.local.md", outputs)
        with self.assertRaisesRegex(ValueError, "mode must be native or managed"):
            self._render(self.root, mode="shared")

    def test_codex_native_generates_agents_without_router_assets_or_toml(self):
        self.root.mkdir(parents=True)
        roles = preset("balanced")["bindings"]["codex"]
        roles["lead"].update(mode="fixed", model="codex-session-test", effort="high")
        outputs, full = codex.render(
            home=self.home,
            root=self.root,
            runtime=self.home / "native-tooling",
            state=self.state,
            roles=roles,
            models=[],
            overlay=None,
            read=lambda path: None,
            mode="native",
        )
        self.assertFalse(full)
        self.assertNotIn(self.root / ".codex" / "config.toml", outputs)
        self.assertNotIn(self.state / "codex-catalog.json", outputs)
        self.assertNotIn(self.home / "native-tooling" / "config" / "runtime-catalog.json", outputs)
        lead = outputs[self.root / ".codex" / "agents" / "engineering_lead.toml"].decode()
        self.assertIn('model = "codex-session-test"', lead)
        self.assertIn(self.root / "AGENT_ROUTING.md", outputs)
        self.assertIn(self.root / ".agents" / "skills" / "decision-driven-engineering" / "SKILL.md", outputs)


if __name__ == "__main__":
    unittest.main()
