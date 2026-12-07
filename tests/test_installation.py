import json
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
import tomllib
from zipfile import ZipFile


PACKAGE = Path(__file__).resolve().parents[1]
INSTALLER = PACKAGE / "install.py"


def run_installer(action, home, package=PACKAGE):
    return subprocess.run([sys.executable, str(package / "install.py"), action,
                           "--codex-home", str(home)], capture_output=True, text=True)


def installed_settings(home):
    return tomllib.loads((home / "config.toml").read_text())


def run_mcp(home):
    settings = installed_settings(home)
    server = settings["mcp_servers"]["task-router"]
    configured_env = server["env"]
    environment = {key: value for key, value in os.environ.items()
                   if key not in {"OPENAI_API_KEY", "TASK_ROUTER_API_KEY",
                                  "SUPERMEMORY_CODEX_API_KEY", "HAES_SUPERMEMORY_REMOTE"}}
    environment.update(configured_env)
    environment["CODEX_HOME"] = str(home)
    messages = [
        {"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
            "protocolVersion": "2025-03-26", "capabilities": {},
            "clientInfo": {"name": "clean-haes-core-test", "version": "1.0"}}},
        {"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}},
        {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
            "name": "routing_status", "arguments": {}}},
    ]
    result = subprocess.run([server["command"], *server["args"]], input="".join(json.dumps(item) + "\n" for item in messages),
                            capture_output=True, text=True, timeout=20, env=environment)
    assert result.returncode == 0, result.stderr
    return [json.loads(line) for line in result.stdout.splitlines()]


class PackageAdoptionTest(unittest.TestCase):
    def test_release_license_and_dependency_notices_reach_installed_runtime(self):
        license_bytes = (PACKAGE / "LICENSE").read_bytes()
        self.assertTrue(license_bytes.startswith(b"MIT License\n"))
        manifest = json.loads((PACKAGE / "manifest.json").read_bytes())
        license_hash = hashlib.sha256(license_bytes).hexdigest()
        self.assertEqual(manifest["files"]["LICENSE"], license_hash)
        self.assertEqual(manifest["runtimeHashes"]["LICENSE"], license_hash)

        with tempfile.TemporaryDirectory(prefix="haes-core-license-") as temporary:
            home = Path(temporary) / "codex"
            installed = run_installer("install", home)
            self.assertEqual(installed.returncode, 0, installed.stderr)
            state = json.loads((home / "haes-core" / "installation.json").read_bytes())
            runtime = Path(state["runtimeRoot"])
            self.assertEqual((runtime / "LICENSE").read_bytes(), license_bytes)
            with ZipFile(PACKAGE / "payload" / "router-runtime.zip") as bundle:
                self.assertEqual(bundle.read("LICENSE"), license_bytes)
                for path in ("node_modules/@modelcontextprotocol/sdk/LICENSE", "node_modules/zod/LICENSE"):
                    notice = bundle.read(path)
                    self.assertTrue(notice, path)
                    self.assertEqual((runtime / path).read_bytes(), notice)
            verified = run_installer("verify", home)
            self.assertEqual(verified.returncode, 0, verified.stderr)

    def test_doctor_reports_clean_home_without_mutation(self):
        with tempfile.TemporaryDirectory(prefix="haes-core-doctor-") as temporary:
            home = Path(temporary) / "codex"
            result = run_installer("doctor", home)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("no installation is recorded", result.stdout)
            self.assertFalse(home.exists())

    def test_recover_interrupted_migration_from_verified_backups(self):
        with tempfile.TemporaryDirectory(prefix="haes-core-recover-") as temporary:
            home = Path(temporary) / "codex"
            backup_root = home / "haes-core" / "backups" / "legacy-migration-fixture"
            backup_root.mkdir(parents=True)
            managed = home / "config.toml"
            original = b'model = "personal"\n'
            transformed = b'model = "personal"\n# switched\n'
            managed.write_bytes(transformed)
            backup = backup_root / "config.bak"
            backup.write_bytes(original)
            relative_backup = backup.relative_to(home / "haes-core" / "backups").as_posix()
            journal = {"schema":"haes-core-migration-journal.v1", "status":"applying",
                       "originals":{"config.toml":{"backup":relative_backup,
                                                     "sha256":hashlib.sha256(original).hexdigest()}},
                       "transformed":{"config.toml":hashlib.sha256(transformed).hexdigest()}}
            (backup_root / "migration-journal.json").write_text(json.dumps(journal))
            result = run_installer("recover-migration", home)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(managed.read_bytes(), original)
            journal_after = json.loads((backup_root / "migration-journal.json").read_text())
            self.assertEqual(journal_after["status"], "rolled_back")

    def test_explicit_legacy_migration_preserves_personal_config_and_rolls_back(self):
        with tempfile.TemporaryDirectory(prefix="haes-core-migrate-") as temporary:
            home = Path(temporary) / "codex"
            old_root = Path(temporary) / "legacy-router"
            old_root.mkdir()
            home.mkdir()
            old_config = ('model = "personal-model"\nmodel_reasoning_effort = "high"\n'
                          '\n[profiles.work]\nmodel = "work-model"\n'
                          '\n[mcp_servers.personal]\ncommand = "personal-tool"\n'
                          '\n# BEGIN task-router managed integration\n[mcp_servers.task-router]\n'
                          'command = "node"\nargs = ["legacy.js"]\n'
                          '\n[mcp_servers.task-router.env]\nTASK_ROUTER_DATA_DIR = "legacy-data"\n'
                          '# END task-router managed integration\n')
            managed_text = "# BEGIN task-router managed integration\nold instructions\n# END task-router managed integration"
            config_path = home / "config.toml"
            agents_path = home / "AGENTS.md"
            routing_path = home / "AGENT_ROUTING.md"
            config_path.write_text(old_config)
            agents_path.write_text("# Personal instructions\n\n" + managed_text + "\n\nKeep my local rules.\n")
            routing_path.write_text("# Routing\n\n" + managed_text + "\n")
            local_role = home / "agents" / "engineering_lead.toml"
            local_role.parent.mkdir()
            local_role.write_text("# User-owned binding\nmodel = 'personal-specialist'\n")
            (home / "auth.json").write_text('{"opaque":"fixture"}')
            state_dirs = [home / "task-router" / name for name in ("data", "data-haes")]
            for directory in state_dirs:
                directory.mkdir(parents=True)
                (directory / "state.json").write_text('{"revision":1328,"data":{"tasks":{}}}')
            records = []
            for path, block in ((config_path, "# BEGIN task-router managed integration\n[mcp_servers.task-router]\ncommand = \"node\"\nargs = [\"legacy.js\"]\n\n[mcp_servers.task-router.env]\nTASK_ROUTER_DATA_DIR = \"legacy-data\"\n# END task-router managed integration"),
                                (agents_path, managed_text), (routing_path, managed_text)):
                records.append({"path": str(path), "block": block,
                                "beforeHash": hashlib.sha256(path.read_bytes()).hexdigest(),
                                "afterHash": hashlib.sha256(path.read_bytes()).hexdigest()})
            legacy_install = {"installedAt": "2026-01-01", "root": str(old_root), "files": records}
            (home / "task-router").mkdir(exist_ok=True)
            (home / "task-router" / "installation.json").write_text(json.dumps(legacy_install))
            result = run_installer("migrate", home)
            self.assertEqual(result.returncode, 0, result.stderr)
            installed = installed_settings(home)
            self.assertEqual(installed["model"], "personal-model")
            self.assertEqual(installed["model_reasoning_effort"], "high")
            self.assertEqual(installed["profiles"]["work"]["model"], "work-model")
            self.assertIn("personal", installed["mcp_servers"])
            self.assertEqual((home / "auth.json").read_text(), '{"opaque":"fixture"}')
            self.assertEqual(local_role.read_text(), "# User-owned binding\nmodel = 'personal-specialist'\n")
            for directory in state_dirs:
                self.assertEqual((directory / "state.json").read_text(), '{"revision":1328,"data":{"tasks":{}}}')
            self.assertIn("Keep my local rules.", agents_path.read_text())
            self.assertEqual(run_installer("verify", home).returncode, 0)
            package_copy = Path(temporary) / "next-package"
            shutil.copytree(PACKAGE, package_copy, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
            major, minor, patch = map(int, (package_copy / "VERSION").read_text().strip().split("."))
            (package_copy / "VERSION").write_text(f"{major}.{minor}.{patch + 1}\n")
            subprocess.run([sys.executable, str(package_copy / "build_manifest.py")], check=True,
                           capture_output=True, text=True)
            legacy_path = home / "task-router" / "installation.json"
            original_legacy = legacy_path.read_bytes()
            legacy_path.write_text(json.dumps({**legacy_install, "root": str(home)}))
            refused = run_installer("update", home, package_copy)
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn("existing task-router installation", refused.stderr)
            legacy_path.write_bytes(original_legacy)
            updated = run_installer("update", home, package_copy)
            self.assertEqual(updated.returncode, 0, updated.stderr)
            self.assertEqual(run_installer("verify", home, package_copy).returncode, 0)
            self.assertEqual(legacy_path.read_bytes(), original_legacy)
            prior_release = run_installer("rollback", home, package_copy)
            self.assertEqual(prior_release.returncode, 0, prior_release.stderr)
            self.assertEqual(run_installer("verify", home).returncode, 0)
            rollback = run_installer("rollback", home)
            self.assertEqual(rollback.returncode, 0, rollback.stderr)
            self.assertEqual(config_path.read_text(), old_config)
            self.assertIn(managed_text, agents_path.read_text())
            self.assertIn(managed_text, routing_path.read_text())
            self.assertEqual((home / "task-router" / "installation.json").read_text(), json.dumps(legacy_install))
            self.assertTrue(all((directory / "state.json").is_file() for directory in state_dirs))

    def test_migration_accepts_verified_revised_blocks_and_replaces_verified_old_skill(self):
        with tempfile.TemporaryDirectory(prefix="haes-core-migrate-seeded-") as temporary:
            home = Path(temporary) / "codex"
            old_root = Path(temporary) / "legacy-router"
            old_root.mkdir()
            (home / "task-router").mkdir(parents=True)
            source_catalog = Path(temporary) / "private-runtime-catalog.json"
            catalog_bytes = json.dumps({"agents":[], "projectReviewPolicies":[
                {"project":"private-fixture", "domain":["payments"], "specialistIds":["local-reviewer"]}]}).encode()
            source_catalog.write_bytes(catalog_bytes)
            current = {
                "config.toml": ('model = "personal-model"\n\n# BEGIN task-router managed integration\n'
                                '[mcp_servers.task-router]\ncommand = "legacy"\n'
                                '\n[mcp_servers.task-router.env]\nTASK_ROUTER_CATALOG_PATH = '
                                + json.dumps(str(source_catalog)) + '\n'
                                '# END task-router managed integration\n'),
                "AGENTS.md": ('# Personal\n\n# BEGIN task-router managed integration\nupdated old policy\n'
                              '# END task-router managed integration\n\nKeep these rules.\n'),
                "AGENT_ROUTING.md": "# Previous routing\n\nPrivate but non-secret policy reference.\n",
            }
            for relative, text in current.items():
                target = home / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text)
            role = home / "skills" / "project-orientation" / "SKILL.md"
            role.parent.mkdir(parents=True)
            role.write_text("# Old canonical HAES skill\n")
            (home / "backups" / "haes-fixture").mkdir(parents=True)
            seeded = []
            for relative, text in [*current.items(), ("skills/project-orientation/SKILL.md", role.read_text())]:
                target = home / relative
                seeded.append({"group":"codex", "path":relative,
                               "installed":hashlib.sha256(target.read_bytes()).hexdigest()})
            history = home / "backups" / "haes-fixture" / "haes-installation.json"
            history.write_text(json.dumps({"files":seeded}))
            stale_block = "# BEGIN task-router managed integration\nold previous wording\n# END task-router managed integration"
            records = []
            for relative, block in (("config.toml", stale_block), ("AGENTS.md", stale_block),
                                    ("AGENT_ROUTING.md", stale_block)):
                records.append({"path":str(home / relative), "block":block})
            (home / "task-router" / "installation.json").write_text(
                json.dumps({"root":str(old_root), "files":records}))
            result = run_installer("migrate", home)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(role.read_bytes(), (PACKAGE / "payload/codex/skills/project-orientation/SKILL.md").read_bytes())
            installed_config = installed_settings(home)
            overlay_path = Path(installed_config["mcp_servers"]["task-router"]["env"]["TASK_ROUTER_CATALOG_PATH"])
            self.assertEqual(overlay_path.resolve(), (home / "haes-core/local/runtime-catalog.json").resolve())
            self.assertEqual(overlay_path.read_bytes(), catalog_bytes)
            self.assertIn("Keep these rules.", (home / "AGENTS.md").read_text())
            self.assertNotIn("Private but non-secret policy reference", (home / "AGENT_ROUTING.md").read_text())
            state = json.loads((home / "haes-core/installation.json").read_text())
            migrated = state["legacyMigration"]
            self.assertEqual(state["catalogOverlaySha256"], hashlib.sha256(catalog_bytes).hexdigest())
            self.assertIn("skills/project-orientation/SKILL.md", migrated["takenOverVerifiedFiles"])
            self.assertIn("AGENT_ROUTING.md", migrated["backups"])
            backup = home / "haes-core" / "backups" / migrated["backups"]["AGENT_ROUTING.md"]["backup"]
            self.assertIn("Private but non-secret policy reference", backup.read_text())

    def test_clean_install_and_real_stdio_mcp_without_personal_auth(self):
        with tempfile.TemporaryDirectory(prefix="haes-core-clean-") as temporary:
            home = Path(temporary) / "new-codex-home"
            result = run_installer("install", home)
            self.assertEqual(result.returncode, 0, result.stderr)
            verified = run_installer("verify", home)
            self.assertEqual(verified.returncode, 0, verified.stderr)
            state = home / "task-router" / "data-haes-v2" / "state.json"
            self.assertFalse(state.exists())
            for _ in range(2):
                replies = run_mcp(home)
                response = {item.get("id"): item for item in replies if "id" in item}
                self.assertIn("routing_status", [tool["name"] for tool in response[1]["result"]["tools"]])
                self.assertTrue(response[2]["result"]["structuredContent"]["ok"])
            self.assertTrue(state.is_file())
            settings = installed_settings(home)
            self.assertEqual(settings["model"], "gpt-6.2-sol")
            self.assertEqual(settings["model_reasoning_effort"], "xhigh")
            self.assertEqual(settings["agents"]["max_concurrent_threads_per_session"], 6)
            router_env = settings["mcp_servers"]["task-router"]["env"]
            self.assertEqual(Path(router_env["TASK_ROUTER_PREVIOUS_DATA_DIR"]).resolve(),
                             (home / "task-router" / "data-haes").resolve())
            self.assertEqual(router_env["TASK_ROUTER_LIVE_ENABLED"], "0")
            self.assertEqual(router_env["TASK_ROUTER_BILLING_APPROVED"], "0")
            self.assertNotIn("TASK_ROUTER_API_KEY", router_env)
            self.assertFalse((home / "auth.json").exists())
            if os.environ.get("HAES_SKIP_NATIVE_ADOPTION") == "1":
                self.skipTest("Native Codex App Server check intentionally skipped by CI; MCP smoke remains covered.")
            codex_executable = shutil.which("codex.exe") or shutil.which("codex")
            self.assertIsNotNone(codex_executable, "Codex App Server is required for the strict configuration adoption test.")
            environment = {key:value for key,value in os.environ.items()
                           if key not in {"OPENAI_API_KEY","TASK_ROUTER_API_KEY","SUPERMEMORY_CODEX_API_KEY"}}
            environment["CODEX_HOME"] = str(home)
            environment["CODEX_EXECUTABLE"] = codex_executable
            native = subprocess.run(["node", str(PACKAGE / "tests" / "native-adoption.mjs")],
                                    capture_output=True, text=True, timeout=60, env=environment)
            self.assertEqual(native.returncode, 0, native.stderr)
            self.assertIn('"strictConfig":true', native.stdout)

    def test_idempotence_preserves_user_content_and_scoped_rollback(self):
        with tempfile.TemporaryDirectory(prefix="haes-core-preserve-") as temporary:
            home = Path(temporary) / "codex"
            home.mkdir()
            (home / "config.toml").write_text('model = "developer-selected-model"\n\n[profiles.local]\nmodel_reasoning_effort = "high"\n')
            (home / "AGENTS.md").write_text("# Developer rules\n\nKeep this paragraph.\n")
            identical_role = home / "agents" / "explorer.toml"
            identical_role.parent.mkdir(parents=True)
            identical_role.write_bytes((PACKAGE / "payload/codex/agents/explorer.toml").read_bytes())
            ledger = home / "task-router" / "data-haes" / "state.json"
            ledger.parent.mkdir(parents=True)
            snapshot = {"revision": 9, "data": {"tasks": {}}}
            encoded = json.dumps(snapshot, separators=(",", ":")).encode("utf-8")
            prior_ledger = json.dumps({"format": 1, **snapshot,
                                       "digest": hashlib.sha256(encoded).hexdigest()},
                                      separators=(",", ":")).encode("utf-8")
            ledger.write_bytes(prior_ledger)
            self.assertEqual(run_installer("install", home).returncode, 0)
            installed = (home / "AGENTS.md").read_text()
            self.assertIn("Keep this paragraph.", installed)
            self.assertEqual(run_installer("install", home).returncode, 0)
            settings = tomllib.loads((home / "config.toml").read_text())
            self.assertEqual(settings["model"], "developer-selected-model")
            self.assertEqual(settings["profiles"]["local"]["model_reasoning_effort"], "high")
            self.assertEqual((home / "AGENTS.md").read_text(), installed)
            self.assertEqual(Path(settings["mcp_servers"]["task-router"]["env"]["TASK_ROUTER_DATA_DIR"]).resolve(),
                             (home / "task-router" / "data-haes-v2").resolve())
            previous_state = Path(settings["mcp_servers"]["task-router"]["env"]["TASK_ROUTER_PREVIOUS_DATA_DIR"])
            self.assertEqual(previous_state.resolve(), ledger.parent.resolve())
            replies = {item.get("id"): item for item in run_mcp(home) if "id" in item}
            self.assertEqual(replies[2]["result"]["structuredContent"]["revision"], 9)
            seeded = home / "task-router" / "data-haes-v2" / "state.json"
            self.assertEqual(json.loads(seeded.read_text())["revision"], 9)
            self.assertEqual(ledger.read_bytes(), prior_ledger)
            self.assertEqual(run_installer("verify", home).returncode, 0)
            result = run_installer("rollback", home)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual((home / "AGENTS.md").read_text(), "# Developer rules\n\nKeep this paragraph.\n")
            self.assertEqual((home / "config.toml").read_text(),
                             'model = "developer-selected-model"\n\n[profiles.local]\nmodel_reasoning_effort = "high"\n')
            self.assertEqual(ledger.read_bytes(), prior_ledger)
            self.assertEqual(identical_role.read_bytes(),
                             (PACKAGE / "payload/codex/agents/explorer.toml").read_bytes())

    def test_different_existing_task_router_is_a_conflict(self):
        with tempfile.TemporaryDirectory(prefix="haes-core-conflict-") as temporary:
            home = Path(temporary) / "codex"
            home.mkdir()
            original = '[mcp_servers.task-router]\ncommand = "custom-router"\nargs = []\n'
            (home / "config.toml").write_text(original)
            result = run_installer("install", home)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("task-router MCP is already configured", result.stderr)
            self.assertEqual((home / "config.toml").read_text(), original)
            self.assertFalse((home / "haes-core" / "installation.json").exists())

    def test_legacy_underscore_alias_is_a_conflict(self):
        with tempfile.TemporaryDirectory(prefix="haes-core-alias-") as temporary:
            home = Path(temporary) / "codex"
            home.mkdir()
            original = '[mcp_servers.task_router]\ncommand = "legacy"\nargs = []\n'
            (home / "config.toml").write_text(original)
            result = run_installer("install", home)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Legacy task_router", result.stderr)
            self.assertEqual((home / "config.toml").read_text(), original)

    def test_update_to_a_new_verified_package_version_preserves_rollback_origin(self):
        with tempfile.TemporaryDirectory(prefix="haes-core-update-") as temporary:
            root = Path(temporary)
            home = root / "codex"
            package_copy = root / "package"
            shutil.copytree(PACKAGE, package_copy, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
            self.assertEqual(run_installer("install", home).returncode, 0)
            old_version = (package_copy / "VERSION").read_text().strip()
            major, minor, patch = map(int, old_version.split("."))
            new_version = f"{major}.{minor}.{patch + 1}"
            (package_copy / "VERSION").write_text(new_version + "\n")
            changed_skill = package_copy / "payload/codex/skills/project-orientation/SKILL.md"
            changed_skill.write_text("# Updated canonical orientation skill\n")
            subprocess.run([sys.executable, str(package_copy / "build_manifest.py")], check=True,
                           capture_output=True, text=True)
            result = run_installer("update", home, package_copy)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(run_installer("verify", home, package_copy).returncode, 0)
            self.assertEqual((home / "skills/project-orientation/SKILL.md").read_text(),
                             "# Updated canonical orientation skill\n")
            settings = tomllib.loads((home / "config.toml").read_text())
            self.assertIn(new_version, settings["mcp_servers"]["task-router"]["args"][0])
            self.assertTrue((home / "haes-core" / "releases" / old_version).is_dir())
            rollback = run_installer("rollback", home, package_copy)
            self.assertEqual(rollback.returncode, 0, rollback.stderr)
            active_after_rollback = tomllib.loads((home / "config.toml").read_text())
            self.assertIn(old_version, active_after_rollback["mcp_servers"]["task-router"]["args"][0])
            self.assertTrue((home / "haes-core" / "releases" / old_version).is_dir())
            self.assertEqual((home / "skills/project-orientation/SKILL.md").read_bytes(),
                             (PACKAGE / "payload/codex/skills/project-orientation/SKILL.md").read_bytes())

    def test_drift_stops_rollback_without_losing_developer_edit(self):
        with tempfile.TemporaryDirectory(prefix="haes-core-drift-") as temporary:
            home = Path(temporary) / "codex"
            self.assertEqual(run_installer("install", home).returncode, 0)
            config = home / "config.toml"
            changed = config.read_text() + "# developer edit\n"
            config.write_text(changed)
            result = run_installer("rollback", home)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("changed", result.stderr)
            self.assertEqual(config.read_text(), changed)


if __name__ == "__main__":
    unittest.main()
