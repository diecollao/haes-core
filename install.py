"""Install, verify, update or roll back this local HAES Core package."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import tomllib
import zipfile
import build_manifest
from datetime import datetime, timezone


VERSION = (Path(__file__).parent / "VERSION").read_text(encoding="utf-8").strip()
PACKAGE = Path(__file__).resolve().parent
BEGIN = "# BEGIN HAES Core managed integration"
END = "# END HAES Core managed integration"
LEGACY_BEGIN = "# BEGIN task-router managed integration"
LEGACY_END = "# END task-router managed integration"
AGENT_BEGIN = "<!-- BEGIN HAES Core managed integration -->"
AGENT_END = "<!-- END HAES Core managed integration -->"
ROUTING_BEGIN = "<!-- BEGIN HAES Core routing policy -->"
ROUTING_END = "<!-- END HAES Core routing policy -->"
AGENT_RELATIVE = Path("AGENTS.md")
MANIFEST_RELATIVE = Path("haes-core") / "installation.json"
LEGACY_CORE_STATE_RELATIVE = Path("task-router") / "data-haes"
STATE_RELATIVE = Path("task-router") / "data-haes-v2"


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def atomic_write(path: Path, data: bytes, *, sync: bool = True) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary_name = tempfile.mkstemp(prefix=".haes-core-", dir=path.parent)
    try:
        with os.fdopen(handle, "wb") as stream:
            stream.write(data)
            stream.flush()
            if sync:
                os.fsync(stream.fileno())
        os.replace(temporary_name, path)
    finally:
        Path(temporary_name).unlink(missing_ok=True)


def read_manifest() -> dict:
    path = PACKAGE / "manifest.json"
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if manifest.get("version") != VERSION or manifest.get("schema") != "haes-core-package.v1":
        raise ValueError("Package version or manifest schema is inconsistent.")
    for relative, expected in manifest["files"].items():
        file = PACKAGE / relative
        if not file.is_file() or sha(file.read_bytes()) != expected:
            raise ValueError(f"Package file hash mismatch: {relative}")
    package_files = {p.relative_to(PACKAGE).as_posix() for p in build_manifest.package_files()}
    if package_files != set(manifest["files"]):
        raise ValueError("Package inventory differs from its manifest.")
    if manifest.get("sourceTreeDigest") != build_manifest.source_tree_hash():
        raise ValueError("Canonical router source digest mismatch.")
    source_commit = manifest.get("sourceCommit")
    if source_commit is not None and not re.fullmatch(r"[0-9a-f]{40}", source_commit):
        raise ValueError("Invalid source commit provenance.")
    return manifest


def managed_block(text: str, new_block: str, begin: str = BEGIN, end: str = END) -> str:
    count_begin = text.count(begin)
    count_end = text.count(end)
    if count_begin != count_end or count_begin > 1:
        raise ValueError("Conflicting HAES Core managed instruction markers.")
    if not count_begin:
        return text.rstrip() + "\n\n" + new_block + "\n"
    start = text.index(begin)
    finish = text.index(end) + len(end)
    return text[:start] + new_block + text[finish:]


def package_payload(home: Path, manifest: dict, preserve_local: bool = False,
                    takeover: set[str] | None = None, catalog_path: Path | None = None) -> dict[Path, bytes]:
    router = home / "haes-core" / "releases" / VERSION / "router"
    contents: dict[Path, bytes] = {}
    archive = PACKAGE / "payload" / "router-runtime.zip"
    for relative in manifest["codexFiles"]:
        source = PACKAGE / "payload" / "codex" / relative
        target = home / relative
        data = source.read_bytes()
        if relative == "AGENTS.md":
            continue
        if relative == "AGENT_ROUTING.md":
            text = data.decode("utf-8")
            block = (text if text.count(ROUTING_BEGIN) == 1 and text.count(ROUTING_END) == 1
                     else f"{ROUTING_BEGIN}\n{text.rstrip()}\n{ROUTING_END}")
            existing = target.read_text(encoding="utf-8") if target.is_file() else ""
            data = managed_block(existing, block, ROUTING_BEGIN, ROUTING_END).encode("utf-8")
            contents[target] = data
            continue
        if (target.is_file() and target.read_bytes() != data and relative.startswith(("agents/", "skills/"))
                and relative not in (takeover or set())):
            if preserve_local and relative not in (takeover or set()):
                # Explicit migrations keep locally maintained roles and skills
                # outside the release manifest instead of overwriting them.
                continue
            raise ValueError(f"Existing Codex role or skill differs and must be reviewed: {relative}")
        if target.is_file() and target.read_bytes() != data and relative not in (takeover or set()):
            if preserve_local:
                continue
            raise ValueError(f"Existing Codex file differs and must be reviewed: {relative}")
        contents[target] = data

    codex_path = home.as_posix()
    data_path = (home / STATE_RELATIVE).as_posix()
    previous_data_path = (home / LEGACY_CORE_STATE_RELATIVE).as_posix()
    catalog = catalog_path or router / "config/runtime-catalog.json"
    command = router / "dist/index.js"
    config_text = (
        f"{BEGIN}\n"
        "[mcp_servers.task-router]\n"
        "enabled = true\n"
        f"command = {json.dumps(shutil.which('node') or 'node')}\n"
        f"args = [{json.dumps(str(command))}]\n"
        "startup_timeout_sec = 30\n"
        "\n[mcp_servers.task-router.env]\n"
        f"TASK_ROUTER_DATA_DIR = {json.dumps(data_path)}\n"
        f"TASK_ROUTER_PREVIOUS_DATA_DIR = {json.dumps(previous_data_path)}\n"
        f"TASK_ROUTER_CATALOG_PATH = {json.dumps(str(catalog))}\n"
        f"TASK_ROUTER_CODEX_HOME = {json.dumps(codex_path)}\n"
        "TASK_ROUTER_REQUIRE_HAES = \"1\"\n"
        "TASK_ROUTER_LIVE_ENABLED = \"0\"\n"
        "TASK_ROUTER_BILLING_APPROVED = \"0\"\n"
        f"{END}\n"
    )
    config = home / "config.toml"
    original = config.read_text(encoding="utf-8") if config.is_file() else ""
    try:
        parsed = tomllib.loads(original)
    except tomllib.TOMLDecodeError as error:
        raise ValueError(f"Existing config.toml is invalid TOML: {error}") from error
    servers = parsed.get("mcp_servers", {})
    existing = servers.get("task-router")
    has_managed = BEGIN in original
    if "task_router" in servers and "task-router" not in servers:
        raise ValueError("Legacy task_router MCP key exists. Resolve it before installing HAES Core.")
    if "task_router" in servers and "task-router" in servers:
        raise ValueError("Both task-router MCP aliases exist. Resolve the conflict before installing HAES Core.")
    if existing and not has_managed:
        raise ValueError("A task-router MCP is already configured outside the HAES Core managed block.")
    config_text = managed_block(original, config_text)
    parsed = tomllib.loads(config_text)
    if "model" not in parsed:
        config_text = 'model = "gpt-6.2-sol"\n' + config_text
    parsed = tomllib.loads(config_text)
    if "model_reasoning_effort" not in parsed:
        # Top-level defaults belong before the first TOML table.
        offset = config_text.find("[")
        if offset < 0:
            config_text = config_text.rstrip() + '\nmodel_reasoning_effort = "xhigh"\n'
        else:
            config_text = config_text[:offset] + 'model_reasoning_effort = "xhigh"\n\n' + config_text[offset:]
    config_text = add_agent_defaults(config_text)
    tomllib.loads(config_text)
    contents[config] = config_text.encode()

    agent_file = home / AGENT_RELATIVE
    agent_text = agent_file.read_text(encoding="utf-8") if agent_file.is_file() else ""
    default_agent = (PACKAGE / "payload/codex/AGENTS.md").read_text(encoding="utf-8")
    replacement = default_agent[default_agent.index(AGENT_BEGIN):default_agent.index(AGENT_END) + len(AGENT_END)]
    agent_text = managed_block(agent_text, replacement, AGENT_BEGIN, AGENT_END)
    contents[agent_file] = agent_text.encode()
    for target in contents:
        assert_inside_home(home, target)
    return contents


def assert_inside_home(home: Path, target: Path) -> None:
    try:
        relative = target.resolve(strict=False).relative_to(home.resolve(strict=False))
    except ValueError:
        raise ValueError(f"Managed path escapes CODEX_HOME: {target}")
    current = home
    if current.exists() and current.is_symlink():
        raise ValueError("CODEX_HOME cannot be a symlink.")
    if target.exists() and target.is_symlink():
        raise ValueError(f"Managed file cannot be a symlink: {target}")
    for part in relative.parts[:-1]:
        current = current / part
        if current.exists() and current.is_symlink():
            raise ValueError(f"Managed path traverses a symlink: {current}")
    if target.exists() and target.is_symlink():
        raise ValueError(f"Managed file cannot be a symlink: {target}")


def add_agent_defaults(config: str) -> str:
    agents = tomllib.loads(config).get("agents", {})
    defaults = {
        "max_concurrent_threads_per_session": "6",
        "default_subagent_model": '"gpt-6-luna"',
        "default_subagent_reasoning_effort": '"medium"',
    }
    missing = [(key, value) for key, value in defaults.items() if key not in agents]
    if not missing:
        return config
    match = re.search(r"(?m)^\[agents\]\s*$", config)
    if not match:
        return config.rstrip() + "\n\n[agents]\n" + "".join(f"{key} = {value}\n" for key, value in missing)
    next_table = re.search(r"(?m)^\[[^\]]+\]\s*$", config[match.end():])
    end = match.end() + next_table.start() if next_table else len(config)
    section = config[match.start():end]
    for key, value in missing:
        section = section.rstrip() + f"\n{key} = {value}\n"
    return config[:match.start()] + section + config[end:]


def ensure_router_tooling(home: Path, version_root: Path, migration: dict | None,
                          prior: dict | None) -> None:
    install_manifest = home / "task-router" / "installation.json"
    if install_manifest.exists():
        assert_inside_home(home, install_manifest)
        previous = prior
        while migration is None and previous:
            migration = previous.get("legacyMigration")
            previous = previous.get("previousInstallation")
        raw = install_manifest.read_bytes()
        root = json.loads(raw).get("root")
        if (not migration or not migration.get("preservedLegacyManifest") or not root
                or Path(root).resolve() != Path(migration["sourceRoot"]).resolve()
                or (migration.get("legacyManifestSha256") and migration["legacyManifestSha256"] != sha(raw))):
            raise ValueError("An existing task-router installation owns this CODEX_HOME. Update it using its own installer or use a separate CODEX_HOME.")
    assert_inside_home(home, version_root)
    assert_inside_home(home, home / LEGACY_CORE_STATE_RELATIVE)
    assert_inside_home(home, home / STATE_RELATIVE)


def backup_and_apply(home: Path, payload: dict[Path, bytes], prior: dict | None) -> dict:
    backup_root = home / "haes-core" / "backups" / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
    assert_inside_home(home, backup_root)
    prior_files = prior.get("managedFiles", {}) if prior else {}
    new_records = {}
    original_bytes = {}
    for target, content in payload.items():
        key = target.relative_to(home).as_posix()
        current = target.read_bytes() if target.is_file() else None
        if prior and key in prior_files:
            if current is None or sha(current) != prior_files[key]["installedSha256"]:
                raise ValueError(f"Managed file drift requires manual review: {key}")
            backup_name = prior_files[key]["backup"]
            before_sha = prior_files[key]["beforeSha256"]
            before = (home / "haes-core" / "backups" / backup_name).read_bytes() if backup_name else None
            if before is not None and sha(before) != before_sha:
                raise ValueError(f"Existing backup integrity mismatch: {key}")
            # `before` is the pre-Core backup and can be absent when the
            # developer already had byte-identical managed content. For an
            # update failure, restore the currently installed release bytes.
            original_bytes[key] = current
        else:
            original_bytes[key] = current
            backup_name = None
            before_sha = sha(current) if current is not None else None
        if current is not None and key not in prior_files and current != content:
            backup_root.mkdir(parents=True, exist_ok=True)
            backup_name = (Path(backup_root.name) / (key.replace("/", "__") + ".bak")).as_posix()
            atomic_write(home / "haes-core" / "backups" / backup_name, current)
        elif current is not None and key in prior_files:
            backup_name = prior_files[key]["backup"]
        new_records[key] = {
            "beforeSha256": before_sha,
            "backup": backup_name,
            "installedSha256": sha(content),
        }

    old_written = []
    try:
        for target, content in payload.items():
            current = target.read_bytes() if target.is_file() else None
            if current == content:
                continue
            old_written.append((target, original_bytes[target.relative_to(home).as_posix()]))
            atomic_write(target, content)
        for target, content in payload.items():
            if not target.is_file() or sha(target.read_bytes()) != sha(content):
                raise ValueError(f"Post-install verification failed: {target.name}")
    except BaseException:
        for target, old in reversed(old_written):
            if old is None:
                target.unlink(missing_ok=True)
            else:
                atomic_write(target, old)
        raise
    return new_records


def validate_release_staging(directory: Path, hashes: dict) -> None:
    """Resume only a staging tree containing verified payload files."""
    allowed_parents = {str(parent) for name in hashes for parent in (Path("router") / name).parents}
    for item in (directory, *directory.rglob("*")):
        status = item.lstat()
        if item.is_symlink() or getattr(status, "st_file_attributes", 0) & 0x400:
            raise ValueError("Release staging contains a linked path.")
        relative = item.relative_to(directory)
        if stat.S_ISDIR(status.st_mode) and str(relative) in allowed_parents:
            continue
        if not stat.S_ISREG(status.st_mode) or not relative.is_relative_to("router"):
            raise ValueError("Release staging contains unowned content.")
        expected = hashes.get(relative.relative_to("router").as_posix())
        if expected and sha(item.read_bytes()) == expected:
            continue
        if re.fullmatch(r"\.haes-core-[a-z0-9_]{8}", item.name) and str(relative.parent) in allowed_parents:
            item.unlink()
            continue
        raise ValueError("Release staging contains changed or unowned content.")


def copy_release(home: Path, manifest: dict, resumable: bool = False, native: bool = False) -> Path:
    target = home / "haes-core" / ("tooling" if native else "releases") / VERSION
    hashes = manifest["nativeRuntimeHashes"] if native else manifest["runtimeHashes"]
    if native and (set(hashes) != set(build_manifest.NATIVE_RUNTIME_FILES)
                   or any(manifest["runtimeHashes"].get(name) != digest for name, digest in hashes.items())):
        raise ValueError("Invalid standalone Native tooling inventory.")
    archive_path = PACKAGE / "payload" / "router-runtime.zip"
    assert_inside_home(home, target / "router")
    if target.exists():
        for relative, digest in hashes.items():
            installed = target / "router" / relative
            assert_inside_home(home, installed)
            if not installed.is_file() or sha(installed.read_bytes()) != digest:
                raise ValueError(f"Existing release drift: {relative}")
        return target
    temporary = target.with_name(f".{VERSION}.installing-{'cli' if resumable else os.getpid()}")
    assert_inside_home(home, temporary)
    if temporary.exists() and not resumable:
        raise ValueError(f"Interrupted release staging exists: {temporary.name}")
    if resumable and temporary.exists():
        validate_release_staging(temporary, hashes)
    try:
        with zipfile.ZipFile(archive_path) as bundle:
            expected_names = set(manifest["runtimeFiles"])
            if set(bundle.namelist()) != expected_names or len(bundle.namelist()) != len(expected_names):
                raise ValueError("Runtime archive inventory mismatch.")
            for info in bundle.infolist():
                if info.filename not in hashes:
                    continue
                relative_path = Path(info.filename)
                mode = info.external_attr >> 16
                if (relative_path.is_absolute() or ".." in relative_path.parts or ":" in info.filename
                        or "\\" in info.filename or mode & 0o170000 == 0o120000
                        or not info.is_dir() and info.file_size > 64 * 1024 * 1024):
                    raise ValueError("Runtime archive contains an unsafe or oversized entry.")
                data = bundle.read(info.filename)
                if sha(data) != hashes[info.filename]:
                    raise ValueError(f"Runtime archive hash mismatch: {info.filename}")
                target_file = temporary / "router" / relative_path
                if info.is_dir():
                    target_file.mkdir(parents=True, exist_ok=True)
                else:
                    if resumable:
                        if not target_file.is_file():
                            atomic_write(target_file, data, sync=False)
                    else:
                        target_file.parent.mkdir(parents=True, exist_ok=True)
                        target_file.write_bytes(data)
        for relative, digest in hashes.items():
            copied = temporary / "router" / relative
            if not copied.is_file() or sha(copied.read_bytes()) != digest:
                raise ValueError(f"Release copy verification failed: {relative}")
    except BaseException:
        if not resumable and temporary.exists() and not temporary.is_symlink():
            shutil.rmtree(temporary)
        raise
    target.parent.mkdir(parents=True, exist_ok=True)
    os.replace(temporary, target)
    return target


def install(home: Path, update: bool = False, migration: dict | None = None,
            takeover: set[str] | None = None, catalog_overlay: Path | None = None) -> None:
    manifest = read_manifest()
    requested_home = home.expanduser().absolute()
    if requested_home.exists() and requested_home.is_symlink():
        raise ValueError("CODEX_HOME cannot be a symlink.")
    home = requested_home.resolve()
    state_path = home / MANIFEST_RELATIVE
    prior = json.loads(state_path.read_text(encoding="utf-8")) if state_path.is_file() else None
    if prior and prior.get("distribution") == "shared-cli":
        raise ValueError("This installation is managed by the haes CLI. Use haes update or haes doctor.")
    if prior and not update:
        if prior["version"] == VERSION:
            verify(home)
            print(f"HAES Core {VERSION} already installed and verified.")
            return
        raise ValueError(f"HAES Core {prior['version']} exists. Use update for an explicit version change.")
    if prior and update:
        if prior.get("version") == VERSION:
            verify(home)
            print(f"HAES Core {VERSION} already current.")
            return
        if catalog_overlay is None and prior.get("catalogOverlayPath"):
            catalog_overlay = Path(prior["catalogOverlayPath"])
        for key, record in prior.get("managedFiles", {}).items():
            target = home / key
            if not target.is_file() or sha(target.read_bytes()) != record["installedSha256"]:
                raise ValueError(f"Managed file drift requires manual review: {key}")
    home.mkdir(parents=True, exist_ok=True)
    version_root = home / "haes-core" / "releases" / VERSION
    ensure_router_tooling(home, version_root, migration, prior)
    verified_takeover = set(takeover or ())
    if prior:
        verified_takeover.update(key for key, record in prior.get("managedFiles", {}).items()
                                  if key.startswith(("agents/", "skills/")))
    payload = package_payload(home, manifest, preserve_local=migration is not None or prior is not None,
                              takeover=verified_takeover,
                              catalog_path=catalog_overlay)
    version_root = copy_release(home, manifest)
    rollback_snapshot = None
    if prior:
        rollback_snapshot = {}
        subdirectory = f"updates/{prior['version']}-to-{VERSION}"
        for key, record in prior["managedFiles"].items():
            target = home / key
            if not target.is_file() or sha(target.read_bytes()) != record["installedSha256"]:
                raise ValueError(f"Managed file drift requires manual review: {key}")
            backup_name = (Path(subdirectory) / (key.replace("/", "__") + ".bak")).as_posix()
            data = target.read_bytes()
            atomic_write(home / "haes-core" / "backups" / backup_name, data)
            rollback_snapshot[key] = {"backup": backup_name, "sha256": sha(data)}
    try:
        managed = backup_and_apply(home, payload, prior)
        state = {"schema": "haes-core-installation.v1", "version": VERSION,
                 "canonicalPackageSha256": sha((PACKAGE / "manifest.json").read_bytes()), "managedFiles": managed,
                 "runtimeRoot": str(home / "haes-core" / "releases" / VERSION / "router"),
                 "stateDir": str(home / STATE_RELATIVE)}
        adoption_assets = manifest["runtimeHashes"].get("scripts/repository-adoption-assets.json")
        if adoption_assets:
            state["repositoryAdoptionAssetsSha256"] = adoption_assets
        if migration is not None:
            state["legacyMigration"] = migration
        if catalog_overlay is not None:
            state["catalogOverlayPath"] = str(catalog_overlay.resolve())
            if catalog_overlay.is_file():
                state["catalogOverlaySha256"] = sha(catalog_overlay.read_bytes())
        if prior:
            state["previousInstallation"] = prior
            state["rollbackSnapshot"] = rollback_snapshot
        atomic_write(state_path, json.dumps(state, indent=2).encode())
    except BaseException:
        if prior and rollback_snapshot:
            for key, record in rollback_snapshot.items():
                data = (home / "haes-core" / "backups" / record["backup"]).read_bytes()
                atomic_write(home / key, data)
        raise
    print(f"HAES Core {VERSION} installed. Backups are under {home / 'haes-core' / 'backups'}.")


def verify(home: Path) -> None:
    manifest = read_manifest()
    requested_home = home.expanduser().absolute()
    if requested_home.exists() and requested_home.is_symlink():
        raise ValueError("CODEX_HOME cannot be a symlink.")
    home = requested_home.resolve()
    state_path = home / MANIFEST_RELATIVE
    state = json.loads(state_path.read_text(encoding="utf-8"))
    if state.get("schema") != "haes-core-installation.v1" or state.get("version") != VERSION:
        raise ValueError("Installed version does not match this package.")
    recorded_manifest = state.get("canonicalPackageSha256")
    actual_manifest = sha((PACKAGE / "manifest.json").read_bytes())
    if recorded_manifest and recorded_manifest != actual_manifest:
        raise ValueError("Canonical package manifest changed since installation; update from this verified package before continuing.")
    for key, record in state["managedFiles"].items():
        target = home / key
        if not target.is_file() or sha(target.read_bytes()) != record["installedSha256"]:
            raise ValueError(f"Managed file drift: {key}")
    for relative in manifest["runtimeFiles"]:
        target = home / "haes-core" / "releases" / VERSION / "router" / relative
        expected = manifest["runtimeHashes"][relative]
        if not target.is_file() or sha(target.read_bytes()) != expected:
            raise ValueError(f"Installed runtime drift: {relative}")
    print(f"HAES Core {VERSION} verified.")


def doctor(home: Path) -> None:
    """Report package and installed-state health without changing files."""
    manifest = read_manifest()
    requested = home.expanduser().absolute()
    if requested.exists() and requested.is_symlink():
        raise ValueError("CODEX_HOME cannot be a symlink.")
    home = requested.resolve()
    pending = sorted((home / "haes-core" / "backups").glob("legacy-migration-*/migration-journal.json"))
    for journal_path in pending:
        journal = json.loads(journal_path.read_text(encoding="utf-8"))
        if journal.get("status") == "applying":
            print(f"Interrupted migration detected. Review backups, then run `python install.py recover-migration --codex-home {home}`.")
    state_path = home / MANIFEST_RELATIVE
    legacy_path = home / "task-router" / "installation.json"
    if state_path.is_file():
        state = json.loads(state_path.read_text(encoding="utf-8"))
        if state.get("schema") != "haes-core-installation.v1":
            raise ValueError("Unrecognized HAES Core installation manifest.")
        if state.get("version") != VERSION:
            print(f"Installed HAES Core {state.get('version')}; package is {VERSION}.")
        else:
            verify(home)
        migration = state.get("legacyMigration")
        if migration:
            print(f"Legacy installation preserved in {migration['backupRoot']}.")
        if state.get("catalogOverlayPath"):
            overlay = Path(state["catalogOverlayPath"])
            actual = sha(overlay.read_bytes()) if overlay.is_file() else "MISSING"
            print(f"Local catalog overlay: {overlay} (sha256 {actual})")
        print(f"Canonical package SHA-256: {sha((PACKAGE / 'manifest.json').read_bytes())}")
        return
    if legacy_path.is_file():
        old = json.loads(legacy_path.read_text(encoding="utf-8"))
        print("Legacy task-router installation detected; explicit migration is available after preflight.")
        print(f"Legacy router root: {old.get('root', '<unknown>')}")
        for candidate in (home / "task-router" / "data", home / LEGACY_CORE_STATE_RELATIVE, home / STATE_RELATIVE):
            state = candidate / "state.json"
            if state.is_file():
                print(f"Preserved state: {candidate} (sha256 {sha(state.read_bytes())})")
        print(f"Canonical package SHA-256: {sha((PACKAGE / 'manifest.json').read_bytes())}")
        return
    print(f"HAES Core {VERSION} package is valid; no installation is recorded for {home}.")
    print(f"Canonical package SHA-256: {sha((PACKAGE / 'manifest.json').read_bytes())}")


def legacy_migration_plan(home: Path) -> tuple[dict, dict[Path, bytes]]:
    """Validate a known legacy install and return exact files plus backups."""
    manifest_path = home / "task-router" / "installation.json"
    if not manifest_path.is_file():
        raise ValueError("No legacy task-router installation manifest was found.")
    legacy = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(legacy.get("files"), list) or not legacy.get("root"):
        raise ValueError("Legacy manifest lacks verified root/file ownership records.")
    if not Path(legacy["root"]).is_dir():
        raise ValueError("Legacy router source is unavailable; migration stopped without changes.")
    files: dict[Path, bytes] = {}
    transforms: dict[Path, bytes] = {}
    for record in legacy["files"]:
        recorded_target = Path(record["path"]).expanduser().absolute()
        try:
            relative = recorded_target.resolve(strict=True).relative_to(home.resolve(strict=True))
        except (ValueError, OSError):
            raise ValueError(f"Legacy managed path is missing or outside CODEX_HOME: {recorded_target}")
        target = home / relative
        if not target.is_file():
            raise ValueError(f"Legacy managed path is missing or outside CODEX_HOME: {target}")
        assert_inside_home(home, recorded_target)
        current = target.read_bytes()
        block = record.get("block")
        block_candidates = ([block.encode("utf-8"), block.replace("\n", "\r\n").encode("utf-8")]
                            if isinstance(block, str) and block else [])
        exact_block = next((candidate for candidate in block_candidates if current.count(candidate) == 1), None)
        if exact_block is not None:
            transformed = current.replace(exact_block, b"", 1)
        else:
            relative = target.relative_to(home).as_posix()
            if not _matches_verified_haes_seed(home, relative, sha(current)):
                raise ValueError(f"Legacy managed block cannot be verified exactly: {target.name}")
            # The full-file digest is proven by a prior HAES seed ledger. Strip
            # the old integration markers even when its inner text was revised.
            text = current.decode("utf-8")
            if LEGACY_BEGIN in text and LEGACY_END in text and text.count(LEGACY_BEGIN) == text.count(LEGACY_END) == 1:
                start = text.index(LEGACY_BEGIN)
                finish = text.index(LEGACY_END, start) + len(LEGACY_END)
                transformed = (text[:start] + text[finish:]).encode("utf-8")
            elif target.name == "AGENT_ROUTING.md":
                # This whole prior HAES file is retained in the hashed backup
                # as an optional local reference, then replaced by canonical
                # bounded policy instead of keeping two conflicting policies.
                transformed = b""
            else:
                raise ValueError(f"Verified legacy file has no safely identifiable managed block: {target.name}")
        files[target] = current
        transforms[target] = transformed
    files[manifest_path] = manifest_path.read_bytes()
    return legacy, {**files, **{Path(f"__TRANSFORM__/{p.relative_to(home).as_posix()}"): b for p, b in transforms.items()}}


def _matches_verified_haes_seed(home: Path, relative: str, current_sha: str) -> bool:
    for history in (home / "backups").glob("haes-*/haes-installation.json"):
        try:
            records = json.loads(history.read_text(encoding="utf-8")).get("files", [])
        except (OSError, json.JSONDecodeError):
            continue
        if any(item.get("group") == "codex" and item.get("path") == relative
               and item.get("installed") == current_sha for item in records):
            return True
    return False


def migrate(home: Path, catalog_overlay: Path | None = None) -> None:
    requested = home.expanduser().absolute()
    if requested.exists() and requested.is_symlink():
        raise ValueError("CODEX_HOME cannot be a symlink.")
    home = requested.resolve()
    if (home / MANIFEST_RELATIVE).exists():
        raise ValueError("HAES Core is already installed; use update or verify.")
    legacy, plan = legacy_migration_plan(home)
    original: dict[Path, bytes] = {path: data for path, data in plan.items() if not path.as_posix().startswith("__TRANSFORM__/")}
    transforms: dict[Path, bytes] = {}
    for pseudo, data in plan.items():
        if pseudo.as_posix().startswith("__TRANSFORM__/"):
            transforms[home / pseudo.as_posix().split("__TRANSFORM__/", 1)[1]] = data
    # Historical install ledgers identify which global skills/roles are still
    # byte-for-byte HAES-owned. Only those can be upgraded automatically.
    takeover: set[str] = set()
    preserved_overrides = []
    for relative in read_manifest()["codexFiles"]:
        target = home / relative
        if not target.is_file() or relative in ("AGENT_ROUTING.md", "AGENTS.md"):
            continue
        current_hash = sha(target.read_bytes())
        verified_old = _matches_verified_haes_seed(home, relative, current_hash)
        if verified_old and current_hash != sha((PACKAGE / "payload" / "codex" / relative).read_bytes()):
            takeover.add(relative)
            original.setdefault(target, target.read_bytes())
        elif not verified_old and current_hash != sha((PACKAGE / "payload" / "codex" / relative).read_bytes()):
            preserved_overrides.append(relative)
    for target, data in original.items():
        if target not in transforms:
            transforms[target] = data
    backup_root = home / "haes-core" / "backups" / ("legacy-migration-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ"))
    assert_inside_home(home, backup_root)
    backup_records = {}
    for path, data in original.items():
        relative = path.relative_to(home).as_posix()
        backup = backup_root / (relative.replace("/", "__") + ".bak")
        atomic_write(backup, data)
        backup_records[relative] = {"backup": backup.relative_to(home / "haes-core" / "backups").as_posix(), "sha256": sha(data)}
    journal_path = backup_root / "migration-journal.json"
    journal = {"schema": "haes-core-migration-journal.v1", "status": "applying",
               "originals": backup_records,
               "transformed": {p.relative_to(home).as_posix(): sha(v) for p, v in transforms.items()}}
    atomic_write(journal_path, json.dumps(journal, indent=2).encode())
    try:
        if catalog_overlay is None:
            config_path = home / "config.toml"
            if config_path.is_file():
                parsed = tomllib.loads(config_path.read_text(encoding="utf-8"))
                configured = parsed.get("mcp_servers", {}).get("task-router", {}).get("env", {}).get("TASK_ROUTER_CATALOG_PATH")
                if configured:
                    candidate = Path(configured).expanduser()
                    if candidate.is_file():
                        catalog_overlay = candidate
        if catalog_overlay is not None:
            source = catalog_overlay.expanduser().resolve()
            if not source.is_file():
                raise ValueError("Requested local catalog overlay does not exist.")
            overlay_data = source.read_bytes()
            json.loads(overlay_data)
            target = home / "haes-core" / "local" / "runtime-catalog.json"
            assert_inside_home(home, target)
            atomic_write(target, overlay_data)
            catalog_overlay = target
        for path, data in transforms.items():
            atomic_write(path, data)
        record = {"sourceRoot": legacy["root"], "backupRoot": str(backup_root), "backups": backup_records,
                  "preservedState": [str(home / path) for path in
                                     (Path("task-router") / "data", LEGACY_CORE_STATE_RELATIVE, STATE_RELATIVE)
                                     if (home / path).exists()],
                  "preservedLegacyManifest": True,
                  "legacyManifestSha256": sha((home / "task-router" / "installation.json").read_bytes()),
                  "takenOverVerifiedFiles": sorted(takeover),
                  "preservedLocalOverrides": sorted(preserved_overrides)}
        install(home, migration=record, takeover=takeover, catalog_overlay=catalog_overlay)
    except BaseException:
        for path, data in original.items():
            atomic_write(path, data)
        journal["status"] = "rolled_back"
        atomic_write(journal_path, json.dumps(journal, indent=2).encode())
        raise
    journal["status"] = "completed"
    atomic_write(journal_path, json.dumps(journal, indent=2).encode())


def recover_migration(home: Path) -> None:
    requested = home.expanduser().absolute()
    if requested.exists() and requested.is_symlink():
        raise ValueError("CODEX_HOME cannot be a symlink.")
    home = requested.resolve()
    journals = sorted((home / "haes-core" / "backups").glob("legacy-migration-*/migration-journal.json"))
    pending = [(path, json.loads(path.read_text(encoding="utf-8"))) for path in journals]
    pending = [(path, data) for path, data in pending if data.get("status") == "applying"]
    if not pending:
        raise ValueError("No interrupted legacy migration is pending recovery.")
    if len(pending) != 1:
        raise ValueError("Multiple interrupted migrations require manual review.")
    journal_path, journal = pending[0]
    state_path = home / MANIFEST_RELATIVE
    if state_path.is_file():
        verify(home)
        journal["status"] = "completed"
        atomic_write(journal_path, json.dumps(journal, indent=2).encode())
        print("The migrated HAES Core installation verifies; marked the interrupted migration complete.")
        return
    plans = []
    transformed = journal.get("transformed", {})
    for key, record in journal["originals"].items():
        target = home / key
        backup = home / "haes-core" / "backups" / record["backup"]
        original = backup.read_bytes()
        if sha(original) != record["sha256"]:
            raise ValueError(f"Migration recovery backup is invalid: {key}")
        current = target.read_bytes() if target.is_file() else None
        if current is not None and sha(current) not in {record["sha256"], transformed.get(key)}:
            raise ValueError(f"Migration recovery found a later edit and stopped: {key}")
        plans.append((target, original))
    for target, data in reversed(plans):
        atomic_write(target, data)
    journal["status"] = "rolled_back"
    atomic_write(journal_path, json.dumps(journal, indent=2).encode())
    print("Restored the original legacy integration from hash-verified migration backups.")


def bootstrap(home: Path, root: Path, mode: str, selection: Path | None,
              owner_confirmed: bool, approved_scope: str | None) -> None:
    home = home.expanduser().resolve()
    state = json.loads((home / MANIFEST_RELATIVE).read_text(encoding="utf-8"))
    if state.get("version") != VERSION:
        raise ValueError("Bootstrap requires an installed release matching this package.")
    verify(home)
    script = home / "haes-core" / "releases" / VERSION / "router" / "scripts" / "haes-bootstrap.mjs"
    if not script.is_file():
        raise ValueError("This release does not contain the verified knowledge bootstrap command.")
    node = shutil.which("node")
    if not node:
        raise ValueError("Node.js is required for the knowledge bootstrap command.")
    command = [node, str(script), mode, "--root", str(root.expanduser().resolve())]
    if selection:
        command.extend(["--selection", str(selection.expanduser().resolve())])
    if owner_confirmed:
        command.append("--owner-confirmed")
    if approved_scope:
        command.extend(["--approved-scope", approved_scope])
    result = subprocess.run(command, check=False)
    if result.returncode:
        raise ValueError(f"Knowledge bootstrap exited with status {result.returncode}.")


def rollback(home: Path) -> None:
    home = home.expanduser().resolve()
    state_path = home / MANIFEST_RELATIVE
    state = json.loads(state_path.read_text(encoding="utf-8"))
    if state.get("distribution") == "shared-cli":
        raise ValueError("This installation is managed by the haes CLI. Use haes rollback.")
    if state.get("schema") != "haes-core-installation.v1":
        raise ValueError("Unrecognized installation manifest.")
    migration = state.get("legacyMigration")
    if migration:
        for key, record in state["managedFiles"].items():
            target = home / key
            if not target.is_file() or sha(target.read_bytes()) != record["installedSha256"]:
                raise ValueError(f"Rollback stopped because a managed file changed: {key}")
        plans = []
        backed_up = set(migration["backups"])
        for key, record in migration["backups"].items():
            backup = home / "haes-core" / "backups" / record["backup"]
            data = backup.read_bytes()
            if sha(data) != record["sha256"]:
                raise ValueError(f"Legacy migration backup is invalid: {key}")
            plans.append((home / key, data))
        for key, record in state.get("managedFiles", {}).items():
            if key in backed_up:
                continue
            target = home / key
            if target.exists():
                if not target.is_file() or sha(target.read_bytes()) != record["installedSha256"]:
                    raise ValueError(f"Rollback stopped because a newly installed file changed: {key}")
                plans.append((target, None))
        for target, data in reversed(plans):
            if data is None:
                target.unlink(missing_ok=True)
            else:
                atomic_write(target, data)
        state_path.unlink()
        print("Restored the verified legacy task-router integration. HAES Core release files and router histories were retained.")
        return
    previous = state.get("previousInstallation")
    if previous:
        snapshot = state.get("rollbackSnapshot", {})
        if set(snapshot) != set(previous["managedFiles"]):
            raise ValueError("Previous release rollback snapshot is incomplete.")
        for key, record in state["managedFiles"].items():
            target = home / key
            if not target.is_file() or sha(target.read_bytes()) != record["installedSha256"]:
                raise ValueError(f"Rollback stopped because a managed file changed: {key}")
        plans = []
        for key, record in snapshot.items():
            backup = home / "haes-core" / "backups" / record["backup"]
            data = backup.read_bytes()
            if sha(data) != record["sha256"] or record["sha256"] != previous["managedFiles"][key]["installedSha256"]:
                raise ValueError(f"Previous release backup is invalid: {key}")
            plans.append((home / key, data))
        for target, data in reversed(plans):
            atomic_write(target, data)
        atomic_write(state_path, json.dumps(previous, indent=2).encode())
        print(f"Restored functioning HAES Core {previous['version']}.")
        return
    plans = []
    for key, record in state["managedFiles"].items():
        target = home / key
        if not target.is_file() or sha(target.read_bytes()) != record["installedSha256"]:
            raise ValueError(f"Rollback stopped because a managed file changed: {key}")
        backup = home / "haes-core" / "backups" / record["backup"] if record["backup"] else None
        old = backup.read_bytes() if backup and backup.is_file() else None
        if record["backup"] and (old is None or sha(old) != record["beforeSha256"]):
            raise ValueError(f"Rollback backup is missing or invalid: {key}")
        if record["backup"] is None and record["beforeSha256"] is not None:
            if sha(target.read_bytes()) != record["beforeSha256"]:
                raise ValueError(f"Pre-existing managed file changed: {key}")
            # It was already identical before installation; preserve it.
            continue
        plans.append((target, old))
    for target, old in reversed(plans):
        if old is None:
            target.unlink()
        else:
            atomic_write(target, old)
    state_path.unlink()
    print("HAES Core integration rolled back. Router state and release files were retained.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["install", "update", "verify", "doctor", "migrate", "recover-migration", "bootstrap", "rollback"])
    parser.add_argument("--codex-home", type=Path, default=Path.home() / ".codex")
    parser.add_argument("--root", type=Path)
    parser.add_argument("--mode", choices=["plan", "apply"], default="plan")
    parser.add_argument("--selection", type=Path)
    parser.add_argument("--owner-confirmed", action="store_true")
    parser.add_argument("--approved-scope")
    parser.add_argument("--catalog-overlay", type=Path)
    args = parser.parse_args()
    if args.action in {"install", "update"}:
        install(args.codex_home, update=args.action == "update")
    elif args.action == "verify":
        verify(args.codex_home)
    elif args.action == "doctor":
        doctor(args.codex_home)
    elif args.action == "migrate":
        migrate(args.codex_home, catalog_overlay=args.catalog_overlay)
    elif args.action == "recover-migration":
        recover_migration(args.codex_home)
    elif args.action == "bootstrap":
        if not args.root:
            parser.error("bootstrap requires --root PROJECT")
        if args.mode == "apply" and (not args.selection or not args.owner_confirmed or not args.approved_scope):
            parser.error("bootstrap apply requires --selection, --owner-confirmed and --approved-scope")
        bootstrap(args.codex_home, args.root, args.mode, args.selection,
                  args.owner_confirmed, args.approved_scope)
    else:
        rollback(args.codex_home)


if __name__ == "__main__":
    main()
