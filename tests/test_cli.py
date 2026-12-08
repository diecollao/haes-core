"""Distribution checks against disposable homes and the packaged shared router."""

from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import tomllib
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from haes_cli import config, transaction as tx
from haes_cli.installation import Scope


ROOT = Path(__file__).resolve().parents[1]
PACKAGE_READY = (ROOT / "manifest.json").is_file()
LEAD = ("--set", "codex.lead.mode=fixed", "--set", "codex.lead.model=candidate-model",
        "--set", "codex.lead.effort=high")


class ConfigTests(unittest.TestCase):
    def test_profiles_and_roundtrip(self):
        for name in config.PRESETS:
            original = config.preset(name)
            self.assertEqual(config.validate(config.load_json(config.json_bytes(original))), original)
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            config.load_json(b'{"a":1,"a":2}')

    def test_discovery_and_manual_validation(self):
        data = config.apply_overrides(config.preset(), ("codex.lead.mode=fixed", "codex.lead.model=current-model"))
        with self.assertRaisesRegex(ValueError, "native catalog"):
            config.validate_models("codex", data["bindings"]["codex"], [{"id": "current-model", "efforts": ["low"]}])
        with self.assertRaisesRegex(ValueError, "Unsupported effort"):
            config.apply_overrides(data, ["claude.lead.effort=ultra"])
        with self.assertRaisesRegex(ValueError, "session"):
            config.apply_overrides(data, ["codex.principal.mode=fixed", "codex.principal.model=current-model"])


class TransactionTests(unittest.TestCase):
    def test_kill_before_commit_restores_every_write_and_preserves_future_drift(self):
        with TemporaryDirectory() as folder:
            base = Path(folder)
            journal, first, second = (base / name for name in ("journal", "first", "second"))
            first.write_bytes(b"user")
            write = tx.write

            def interrupted(path, data, roots):
                if path == second:
                    raise KeyboardInterrupt
                write(path, data, roots)

            with patch.object(tx, "write", side_effect=interrupted), self.assertRaises(KeyboardInterrupt):
                tx.commit(journal, {first: (b"user", b"updated"), second: (None, b"new")}, (base,))
            self.assertEqual(first.read_bytes(), b"updated")
            first.write_bytes(b"later edit")
            with self.assertRaisesRegex(ValueError, "later edit"):
                tx.recover(journal, (base,))
            self.assertEqual(first.read_bytes(), b"later edit")
            first.write_bytes(b"updated")
            self.assertTrue(tx.recover(journal, (base,)))
            self.assertEqual(first.read_bytes(), b"user")
            self.assertFalse(second.exists())
            self.assertFalse(journal.exists())

    def test_rejects_unreadable_after_image_before_any_writes(self):
        with TemporaryDirectory() as folder:
            base = Path(folder)
            journal, document = base / "transaction.json", base / "config.toml"
            with patch.object(tx, "MAX_RESOURCE_BYTES", 10), self.assertRaisesRegex(ValueError, "Planned resource"):
                tx.commit(journal, {document: (None, b"one byte over")}, (base,))
            self.assertFalse(document.exists())
            self.assertFalse(journal.exists())

    def test_failed_update_restores_prior_exact_bytes(self):
        with TemporaryDirectory() as folder:
            base = Path(folder)
            journal, first, second = (base / name for name in ("journal", "first", "second"))
            first.write_bytes(b"working-previous")
            write = tx.write

            def failed(path, data, roots):
                if path == second and data == b"expected":
                    raise OSError("simulated failure")
                write(path, data, roots)

            with patch.object(tx, "write", side_effect=failed), self.assertRaisesRegex(OSError, "simulated"):
                tx.commit(journal, {first: (b"working-previous", b"update"), second: (None, b"expected")}, (base,))
            self.assertEqual(first.read_bytes(), b"working-previous")
            self.assertFalse(journal.exists())


@unittest.skipUnless(PACKAGE_READY, "Build the HAES release first.")
class CliTests(unittest.TestCase):
    def setUp(self):
        self.temporary = TemporaryDirectory(prefix="haes-cli-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.state_home = self.root / "private settings"
        self.codex = self.root / "Codex home"
        self.claude = self.root / "Claude account"
        self.env = {key: value for key, value in os.environ.items()
                    if key not in {"CODEX_SESSION_ID", "CODEX_THREAD_ID", "HAES_CALLER_CWD"}}

    def cli(self, *args, want=0):
        arguments = [sys.executable, "-B", "-m", "haes_cli", *map(str, args), "--haes-home", str(self.state_home),
                     "--codex-home", str(self.codex), "--claude-home", str(self.claude)]
        result = subprocess.run(arguments, cwd=ROOT, env=self.env, text=True, capture_output=True, timeout=60)
        self.assertEqual(result.returncode, want, result.stdout + result.stderr)
        return result

    def probe_mcp(self, server, expected):
        requests = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
                "protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "fixture", "version": "1"}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "runtime_capabilities", "arguments": {}}},
        ]
        result = subprocess.run([server["command"], *server["args"]],
                                env={**self.env, **server["env"]},
                                input="\n".join(map(json.dumps, requests)) + "\n", encoding="utf-8",
                                capture_output=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        messages = {row["id"]: row for row in map(json.loads, result.stdout.splitlines()) if "id" in row}
        tools = {tool["name"] for tool in messages[2]["result"]["tools"]}
        self.assertEqual(messages[3]["result"]["structuredContent"]["mode"], expected)
        self.assertEqual("authorize_scope" in tools, expected == "full")
        self.assertEqual("worktree_cleanup" in tools, expected == "full")

    def test_both_dry_run_install_repeat_and_probe(self):
        self.cli("setup", "--runtime", "both", "--mode", "managed", "--dry-run", "--json", *LEAD)
        self.assertEqual(list(self.root.iterdir()), [])
        self.cli("setup", "--runtime", "both", "--mode", "managed", "--yes", *LEAD)
        status = json.loads(self.cli("status", "--json").stdout)
        self.assertEqual(status["runtimes"], ["codex", "claude"])
        self.assertEqual(status["mode"], "managed")
        self.assertEqual(status["routerAccess"], {"codex": "full", "claude": "read-only"})
        self.assertEqual(status["runtimeIntegrity"], "verified")
        native = tomllib.loads((self.codex / "config.toml").read_text())
        self.assertNotIn("model", native)
        self.assertNotIn("agents", native)
        self.probe_mcp(native["mcp_servers"]["task-router"], "full")
        claude_mcp = json.loads((self.claude / ".claude.json").read_text())
        self.probe_mcp(claude_mcp["mcpServers"]["haes-task-router"], "read-only")
        plan = json.loads(self.cli("setup", "--runtime", "both", "--yes", "--json").stdout)
        self.assertEqual(plan["changes"], [])
        self.assertEqual(list(native["mcp_servers"]), ["task-router"])

    def test_native_default_installs_only_standalone_tools_for_both_runtimes(self):
        self.codex.mkdir()
        self.claude.mkdir()
        codex_config = self.codex / "config.toml"
        claude_config = self.claude / ".claude.json"
        codex_config.write_bytes(b'[mcp_servers.user]\ncommand = "fixture"\n')
        claude_config.write_bytes(b'{"mcpServers":{"user":{"command":"fixture"}}}')
        before = (codex_config.read_bytes(), claude_config.read_bytes())
        response = json.loads(self.cli("setup", "--runtime", "both", "--yes", "--json", *LEAD).stdout)
        status = json.loads(self.cli("doctor", "--json").stdout)
        self.assertEqual(response["mode"], "native")
        self.assertEqual(status["routerAccess"], {"codex": "none", "claude": "none"})
        self.assertEqual(status["runtimeIntegrity"], "verified")
        runtime = Path(status["runtimeRoot"])
        self.assertTrue((runtime / "scripts" / "knowledge-graph.mjs").is_file())
        self.assertTrue((runtime / "dist" / "worktree-git.js").is_file())
        self.assertFalse((runtime / "dist" / "index.js").exists())
        self.assertFalse((runtime / "node_modules").exists())
        self.assertFalse((self.codex / "haes-core" / "installation.json").exists())
        self.assertEqual((codex_config.read_bytes(), claude_config.read_bytes()), before)
        self.assertTrue((self.codex / "agents" / "engineering_lead.toml").is_file())
        self.assertTrue((self.claude / ".claude" / "agents" / "haes-lead.md").is_file())

    def test_switch_modes_keeps_models_evidence_and_supports_rollback(self):
        self.cli("setup", "--runtime", "both", "--yes", *LEAD)
        bindings = self.cli("config", "export").stdout
        self.cli("config", "--mode", "managed", "--yes")
        self.assertEqual(json.loads(self.cli("status").stdout)["mode"], "managed")
        codex_file = self.codex / "config.toml"
        claude_file = self.claude / ".claude.json"
        self.assertTrue(codex_file.is_file())
        self.assertTrue(claude_file.is_file())
        history = self.codex / "task-router" / "data-haes-v2" / "state.json"
        history.parent.mkdir(parents=True)
        history.write_bytes(b"historical task evidence fixture")
        self.cli("config", "--mode", "native", "--yes")
        self.assertFalse(codex_file.exists())
        self.assertFalse(claude_file.exists())
        self.assertEqual(self.cli("config", "export").stdout, bindings)
        self.assertEqual(history.read_bytes(), b"historical task evidence fixture")
        claude_file.write_text(json.dumps({"mcpServers": {"haes-task-router": {"command": "other"}}}))
        self.assertIn("overwrite content", self.cli("rollback", "--yes", want=1).stderr)
        self.assertIn("other", claude_file.read_text())
        claude_file.unlink()
        self.cli("rollback", "--yes")
        self.assertEqual(json.loads(self.cli("status").stdout)["mode"], "managed")
        self.assertTrue(codex_file.is_file())
        self.assertTrue(claude_file.is_file())
        self.assertEqual(history.read_bytes(), b"historical task evidence fixture")
        self.assertEqual(self.cli("config", "export").stdout, bindings)

    def test_rerun_completes_verified_partial_runtime_staging(self):
        version = (ROOT / "VERSION").read_text().strip()
        staging = self.codex / "haes-core" / "releases" / f".{version}.installing-cli" / "router"
        staging.mkdir(parents=True)
        with ZipFile(ROOT / "payload" / "router-runtime.zip") as archive:
            (staging / "package.json").write_bytes(archive.read("package.json"))
        self.cli("setup", "--runtime", "codex", "--mode", "managed", "--yes", *LEAD)
        self.assertFalse(staging.exists())
        self.assertEqual(json.loads(self.cli("doctor", "--json").stdout)["runtimeIntegrity"], "verified")

    @unittest.skipUnless(os.environ.get("HAES_RUN_NATIVE_CLI") == "1", "Opt in to the installed Codex App Server.")
    def test_native_codex_loads_shared_install_and_skills(self):
        executable = shutil.which("codex")
        self.assertIsNotNone(executable)
        self.cli("setup", "--runtime", "codex", "--yes", *LEAD)
        status = json.loads(self.cli("status", "--json").stdout)
        env = {key: value for key, value in self.env.items() if key not in {
            "OPENAI_API_KEY", "TASK_ROUTER_API_KEY", "SUPERMEMORY_CODEX_API_KEY",
        }}
        env.update(CODEX_HOME=str(self.codex), CODEX_EXECUTABLE=executable, HAES_NATIVE_TOOLING_ROOT=status["runtimeRoot"])
        result = subprocess.run(["node", str(ROOT / "tests" / "native-adoption.mjs")], env=env,
                                capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('"providerRequests":0', result.stdout)
        self.assertIn('"routerRegistered":false', result.stdout)

    def test_managed_cli_applies_reviewed_plan_from_native_request(self):
        self.cli("setup", "--runtime", "codex", "--mode", "managed", "--yes", *LEAD)
        project = self.root / "sample"
        project.mkdir()
        subprocess.run(["git", "-C", str(project), "init", "--quiet"], check=True)
        (project / "README.md").write_text("# Fixture\n", encoding="utf-8")
        thread = "019b0000-0000-7000-8000-000000000001"
        self.env["CODEX_SESSION_ID"] = thread
        message_id = "fixture-request"
        item = {"type": "userMessage", "id": message_id, "content": [
            {"type": "text", "text": "Initialize HAES in sample."}]}
        with closing(sqlite3.connect(self.codex / "thread_history_1.sqlite")) as db, db:
            db.execute("""CREATE TABLE thread_items (
                thread_id, turn_id, item_id, created_at_ms, rollout_ordinal, item_type, item_json)""")
            db.execute("INSERT INTO thread_items VALUES (?, ?, ?, ?, ?, ?, ?)",
                       (thread, "turn", message_id, int(time.time() * 1000), 1, "userMessage", json.dumps(item)))
        planned = json.loads(self.cli("init", "plan", "--root", project, "--inspect-native-request").stdout)
        self.assertEqual(planned["state"], "NOT_INITIALIZED", planned["diagnostics"])
        self.assertIsNotNone(planned["nativeRequest"], planned["diagnostics"])
        self.assertEqual(planned["nativeRequest"]["messageId"], message_id)
        result = json.loads(self.cli("init", "apply", "--root", project, "--native-request", message_id,
                                     "--plan-fingerprint", planned["planFingerprint"]).stdout)
        self.assertEqual(result["state"], "INITIALIZED")
        self.assertTrue((project / ".haes" / "adoption.json").is_file())
        self.assertFalse((project / "docs" / "INDEX.md").exists())

    def test_claude_reviewed_knowledge_init_plan_and_apply(self):
        self.cli("setup", "--runtime", "claude", "--yes")
        project = self.root / "knowledge"
        project.mkdir()
        (project / "README.md").write_text("# Documented fixture\n", encoding="utf-8")
        planned = json.loads(self.cli("init", "plan", "--runtime", "claude", "--root", project).stdout)
        self.assertEqual(planned["index"]["state"], "absent")
        self.assertFalse((project / "docs").exists())
        selection = self.root / "reviewed-selection.json"
        selection.write_text(json.dumps({"schema": "haes.knowledge-bootstrap.selection.v1", "reviewed": True,
                                         "planFingerprint": planned["fingerprint"], "sources": [
                                             {"path": "README.md", "reason": "Project introduction"}]}))
        completed = self.cli("init", "apply", "--runtime", "claude", "--root", project, "--selection", selection, "--yes")
        self.assertEqual(json.loads(completed.stdout)["outcome"], "CREATED")
        self.assertIn("README.md", (project / "docs" / "INDEX.md").read_text())
        self.assertTrue(json.loads(self.cli("graph", "validate", "--root", project).stdout)["valid"])

    def test_local_tools_start_beneath_a_linked_home_parent(self):
        physical = self.root / "physical"
        physical.mkdir()
        alias = self.root / "linked parent"
        try:
            alias.symlink_to(physical, target_is_directory=True)
        except OSError as error:
            if getattr(error, "winerror", None) == 1314:
                self.skipTest("Creating directory symlinks requires Windows developer mode or elevation.")
            raise
        self.state_home = alias / "preferences"
        self.cli("setup", "--runtime", "claude", "--yes")
        project = self.root / "knowledge"
        (project / "docs").mkdir(parents=True)
        (project / "docs" / "INDEX.md").write_text("# Fixture index\n", encoding="utf-8")
        result = self.cli("init", "plan", "--runtime", "claude", "--root", project)
        self.assertEqual(json.loads(result.stdout)["index"]["state"], "exists")
        result = self.cli("graph", "validate", "--root", project)
        self.assertTrue(json.loads(result.stdout)["valid"])

    def test_claude_uninstall_preserves_other_hooks_and_connections(self):
        self.claude.mkdir()
        original = {"mcpServers": {"user-tool": {"command": "fixture"}}, "preferences": "keep"}
        path = self.claude / ".claude.json"
        path.write_text(json.dumps(original))
        self.cli("setup", "--runtime", "claude", "--mode", "managed", "--yes")
        after = json.loads(path.read_text())
        after["mcpServers"]["added-later"] = {"command": "keep"}
        path.write_text(json.dumps(after))
        settings = self.claude / ".claude" / "settings.json"
        after = json.loads(settings.read_text())
        after["permissions"] = {"deny": ["fixture"]}
        after["hooks"]["SessionStart"].append({"hooks": [{"type": "command", "command": "local"}]})
        settings.write_text(json.dumps(after))
        self.cli("uninstall", "--yes")
        self.assertEqual(set(json.loads(path.read_text())["mcpServers"]), {"user-tool", "added-later"})
        self.assertEqual(json.loads(settings.read_text())["hooks"]["SessionStart"],
                         [{"hooks": [{"type": "command", "command": "local"}]}])
        self.assertEqual(json.loads(settings.read_text())["permissions"], {"deny": ["fixture"]})
        self.assertFalse((self.claude / ".claude" / "agents" / "haes-lead.md").exists())
        self.assertFalse(self.codex.exists())

    def test_codex_reconfigure_rollback_and_user_toml(self):
        self.codex.mkdir()
        native = self.codex / "config.toml"
        native.write_text('model = "developer-model"\n')
        self.cli("setup", "--runtime", "codex", "--mode", "managed", "--yes", *LEAD)
        lead = self.codex / "agents" / "engineering_lead.toml"
        self.cli("config", "--codex", "--set", "codex.lead.model=another-model", "--yes")
        self.assertEqual(tomllib.loads(lead.read_text())["model"], "another-model")
        self.cli("rollback", "--yes")
        self.assertEqual(tomllib.loads(lead.read_text())["model"], "candidate-model")
        native.write_bytes(("editor = true\n" + native.read_text()).replace("\n", "\r\n").encode())
        self.cli("uninstall", "--yes")
        self.assertEqual(tomllib.loads(native.read_text()), {"model": "developer-model", "editor": True})

    def test_drift_blocks_uninstall_and_status_reports_it(self):
        self.cli("setup", "--runtime", "codex", "--yes", *LEAD)
        lead = self.codex / "agents" / "engineering_lead.toml"
        lead.write_text('name = "own-override"\n')
        self.assertIn("Managed HAES content changed", self.cli("uninstall", "--yes", want=1).stderr)
        self.assertIn(str(lead), json.loads(self.cli("status", "--json", want=1).stdout)["conflicts"])
        self.assertEqual(lead.read_text(), 'name = "own-override"\n')

    def test_repositories_keep_generated_personal_files_out_of_git(self):
        project = self.root / "project"
        project.mkdir()
        subprocess.run(["git", "-C", str(project), "init", "--quiet"], check=True)
        scope = ("--scope", "repository", "--root", project)
        self.cli("setup", "--runtime", "both", "--mode", "managed", "--yes", *scope)
        excluded = subprocess.run(["git", "-C", str(project), "check-ignore", ".mcp.json", ".codex/config.toml",
                                   ".claude/agents/haes-lead.md"], text=True, capture_output=True, check=True).stdout
        self.assertIn(".mcp.json", excluded)
        self.assertIn(".codex/config.toml", excluded)
        self.assertIn(".claude/agents/haes-lead.md", excluded)
        self.assertTrue((project / "AGENTS.md").is_file())
        self.assertFalse(self.codex.exists())
        self.assertFalse(self.claude.exists())
        self.cli("uninstall", "--yes", *scope)
        self.assertFalse((project / ".mcp.json").exists())

    def test_legacy_install_preserved_while_adding_claude_and_migrates_on_request(self):
        legacy = subprocess.run([sys.executable, "-B", str(ROOT / "install.py"), "install", "--codex-home", str(self.codex)],
                                cwd=ROOT, capture_output=True, text=True, timeout=60)
        self.assertEqual(legacy.returncode, 0, legacy.stdout + legacy.stderr)
        registration = self.codex / "haes-core" / "installation.json"
        prior = json.loads(registration.read_bytes())
        backup_path = "synthetic-before/lead.toml"
        backup = self.codex / "haes-core" / "backups" / backup_path
        backup.parent.mkdir(parents=True)
        backup.write_text('name = "developer previously managed lead"\n')
        prior["managedFiles"]["agents/engineering_lead.toml"].update(
            backup=backup_path, beforeSha256=hashlib.sha256(backup.read_bytes()).hexdigest())
        registration.write_text(json.dumps(prior))
        snapshot = registration.read_bytes()
        self.cli("setup", "--runtime", "claude", "--yes")
        self.assertEqual(registration.read_bytes(), snapshot)
        self.cli("setup", "--runtime", "both", "--mode", "managed", "--yes")
        config_data = json.loads(self.cli("config", "export").stdout)
        self.assertEqual(config_data["bindings"]["codex"]["lead"]["model"], "gpt-6.2-sol")
        self.assertEqual(json.loads(registration.read_text())["distribution"], "shared-cli")
        self.cli("rollback", "--yes")
        self.assertEqual(registration.read_bytes(), snapshot)
        self.assertFalse((self.claude / ".claude.json").exists())
        self.assertEqual(json.loads(self.cli("status").stdout)["mode"], "native")

    def test_config_export_import_and_recovery_report(self):
        exported = self.root / "preferences.json"
        exported.write_text(self.cli("config", "export").stdout)
        self.cli("config", "import", "--file", exported, "--yes")
        self.assertEqual(json.loads(exported.read_text()), json.loads(self.cli("config", "export").stdout))
        scope = Scope(self.state_home, self.codex, self.claude, None)
        self.assertFalse(scope.manifest_path.exists())


if __name__ == "__main__":
    unittest.main()
