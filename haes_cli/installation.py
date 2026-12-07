"""Plan and apply scoped configuration using the existing release format."""

from hashlib import sha256
import os
from pathlib import Path
import subprocess
import tomllib

import install
from . import claude, codex, transaction as tx
from .config import EXECUTION_MODES, json_bytes, load_json


SECTIONS = (
    (install.BEGIN, install.END),
    (install.AGENT_BEGIN, install.AGENT_END),
    (install.ROUTING_BEGIN, install.ROUTING_END),
    ("<!-- BEGIN HAES Core managed instructions -->", "<!-- END HAES Core managed instructions -->"),
    ("<!-- BEGIN HAES Core managed global instructions -->", "<!-- END HAES Core managed global instructions -->"),
    ("# BEGIN HAES local runtime files", "# END HAES local runtime files"),
)
FORMAT = "haes-scope-installation.v1"


def region(data, markers):
    if not data:
        return None
    begin, end = (marker.encode() for marker in markers)
    if not data.count(begin) and not data.count(end):
        return None
    if data.count(begin) != 1 or data.count(end) != 1 or data.index(begin) >= data.index(end):
        raise ValueError("Conflicting HAES ownership markers.")
    return data.index(begin), data.index(end) + len(end)


def section(data, markers):
    bounds = region(data, markers)
    return data[slice(*bounds)] if bounds else None


def replace_section(current, old, markers):
    bounds = region(current, markers)
    if bounds:
        start, end = bounds
        if old is None:
            if current[end:end + 2] == b"\r\n":
                end += 2
            elif current[end:end + 1] == b"\n":
                end += 1
        elif b"\r\n" in current[start:end]:
            old = old.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
        return (current[:start] + (old or b"") + current[end:]) or None
    if old is not None:
        return (current or b"") + (b"\n\n" if current else b"") + old + b"\n"
    return current


def object_bytes(source):
    value = load_json(source) if source is not None else {}
    if not isinstance(value, dict):
        raise ValueError("Managed native JSON file must contain an object.")
    return value


def get_nested(value, keys):
    current = value
    for key in keys:
        if not isinstance(current, dict):
            raise ValueError("Managed native JSON path is no longer an object.")
        if key not in current:
            return None
        current = current[key]
    return current


def replace_nested(current, keys, value, preserve):
    key = keys[0]
    if len(keys) == 1:
        if value is None:
            current.pop(key, None)
        else:
            current[key] = value
        return
    child = current.setdefault(key, {})
    if not isinstance(child, dict):
        raise ValueError("Managed native JSON path is no longer an object.")
    keep_container = isinstance(preserve.get(key), dict)
    replace_nested(child, keys[1:], value, preserve.get(key, {}) if keep_container else {})
    if not child and not keep_container:
        current.pop(key, None)


def extract(data, owner):
    if owner["type"] == "section":
        return section(data, owner["markers"])
    if owner["type"] == "json":
        value = get_nested(object_bytes(data), owner["keys"])
        if owner["keys"] == ["hooks", "SessionStart"]:
            if value is not None and not isinstance(value, list):
                raise ValueError("Claude SessionStart hooks must be an array.")
            return [entry for entry in (value or []) if claude.is_managed_session_hook(entry)]
        return value
    return data


def replace(current, desired, owner):
    if owner["type"] == "section":
        return replace_section(current, extract(desired, owner), owner["markers"])
    if owner["type"] == "json":
        after = object_bytes(desired)
        before = object_bytes(current)
        value = extract(desired, owner)
        keys = owner["keys"]
        if keys == ["hooks", "SessionStart"]:
            other = [entry for entry in (get_nested(before, keys) or []) if not claude.is_managed_session_hook(entry)]
            value = other + value if other or value else get_nested(after, keys)
        replace_nested(before, keys, value, after)
        return json_bytes(before) if before or desired is not None else None
    return desired


def detach(path, current, record):
    before, after = tx.unpack(record["before"]), tx.unpack(record["after"])
    if current == after:
        return before
    owner = record["owner"]
    current_part, managed_part = extract(current, owner), extract(after, owner)
    if owner["type"] == "section" and current_part is not None and managed_part is not None:
        current_part = current_part.replace(b"\r\n", b"\n")
        managed_part = managed_part.replace(b"\r\n", b"\n")
    if current_part != managed_part:
        raise ValueError(f"Managed HAES content changed. Preserve it and resolve the conflict: {path}")
    return replace(current, before, owner)


def restore_resource(path, detached, before, after, owner):
    if detached == before:
        return after
    if owner["type"] == "file":
        if detached is None:
            return after
        raise ValueError(f"Previous version would overwrite a changed file: {path}")
    if extract(detached, owner) != extract(before, owner):
        raise ValueError(f"Previous version would overwrite content in a managed section: {path}")
    restored = replace(detached, after, owner)
    if path.name == "config.toml" and restored is not None:
        servers = tomllib.loads(restored.decode()).get("mcp_servers", {})
        if "task-router" in servers and "task_router" in servers:
            raise ValueError("Resolve the conflicting task-router registration before rollback.")
    elif owner["type"] == "json" and owner["keys"] == ["mcpServers", "haes-task-router"]:
        available = get_nested(object_bytes(detached), ["mcpServers"]) or {}
        claude.check_router_conflicts(available)
    return restored


def output_owner(path, data, new_claude):
    if path in new_claude and path.suffix == ".json":
        keys, = claude.owned_json(path, path.parent, None)
        return {"type": "json", "keys": list(keys)}
    if path.suffix in (".md", ".toml") or path.name == "exclude":
        for markers in SECTIONS:
            if region(data, markers):
                return {"type": "section", "markers": list(markers)}
    return {"type": "file"}


class Scope:
    def __init__(self, home, codex_home, claude_home, root):
        self.home = Path(os.path.abspath(home))
        self.codex_home = Path(os.path.abspath(codex_home))
        self.claude_home = Path(os.path.abspath(claude_home))
        self.root = Path(os.path.abspath(root)) if root else None
        self.exclude = None
        if self.root:
            self.root = Path(self.git("rev-parse", "--show-toplevel").strip())
            common = Path(self.git("rev-parse", "--path-format=absolute", "--git-common-dir").strip())
            self.exclude = common / "info" / "exclude"
        self.roots = tuple({self.home, self.codex_home, self.claude_home,
                            *((self.root, self.exclude.parent) if self.root else ())})
        scope_key = os.path.normcase(str(self.root)) if self.root else "global"
        location = "\0".join((scope_key, os.path.normcase(str(self.codex_home)), os.path.normcase(str(self.claude_home))))
        self.state = self.home / "scopes" / sha256(location.encode()).hexdigest()[:24]
        self.manifest_path = self.state / "installation.json"
        self.previous_path = self.state / "rollback.json"
        self.journal = self.state / "transaction.json"
        self.config = self.home / "config.json"
        self.registration = self.codex_home / install.MANIFEST_RELATIVE

    def git(self, *args):
        redirect = {"GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR",
                    "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"}
        environment = {key: value for key, value in os.environ.items() if key not in redirect}
        result = subprocess.run(["git", "-c", "core.fsmonitor=false", "-C", str(self.root), *args], text=True,
                                env=environment,
                                capture_output=True, check=True, timeout=10)
        return result.stdout

    def read(self, path):
        return tx.read(path, self.roots)

    def state_record(self):
        data = self.read(self.manifest_path)
        if data is None:
            return None
        state = load_json(data)
        if (state.get("schema") != FORMAT or not isinstance(state.get("resources"), dict)
                or state.get("mode", "managed") not in EXECUTION_MODES):
            raise ValueError("Invalid HAES scope manifest.")
        return state

    def legacy(self):
        data = self.read(self.registration)
        installed = self.state_record()
        if self.root is not None or (installed and "codex" in installed["runtimes"]) or data is None:
            return None
        state = load_json(data)
        if state.get("schema") != "haes-core-installation.v1" or state.get("distribution") == "shared-cli":
            raise ValueError("This Codex installation is managed by another HAES home. Use its original CLI scope.")
        return state

    def read_legacy_resources(self, legacy):
        routes = {}
        for relative, record in legacy["managedFiles"].items():
            path = tx.checked(self.codex_home / relative, (self.codex_home,))
            current = self.read(path)
            if current is None or sha256(current).hexdigest() != record["installedSha256"]:
                raise ValueError(f"Legacy HAES content changed. Review before migration: {path}")
            old = None
            if record["backup"]:
                backup_root = self.codex_home / "haes-core" / "backups"
                old = self.read(tx.checked(backup_root / record["backup"], (backup_root,)))
                if old is None or sha256(old).hexdigest() != record["beforeSha256"]:
                    raise ValueError(f"Legacy HAES backup failed verification: {path}")
            elif record["beforeSha256"] == record["installedSha256"]:
                old = current
            if relative == "config.toml":
                old = replace_section(current, None, (install.BEGIN, install.END))
            routes[path] = old
        return routes

    def local_exclude(self, desired, read):
        tracked = set(self.git("ls-files", "-z").split("\0"))
        for path in desired:
            if not path.is_relative_to(self.root):
                continue
            relative = path.relative_to(self.root).as_posix()
            if relative in ("AGENTS.md", "AGENT_ROUTING.md"):
                continue
            if relative in tracked:
                raise ValueError(f"Repository tracks {relative}. Use global setup to keep personal runtime settings out of Git.")
        # Per-worktree local provisioning is intentionally shared by this Git repository's exclude file.
        # Never replace a block written by another scope.
        original = read(self.exclude)
        if region(original, SECTIONS[-1]):
            raise ValueError("Git exclude already contains a HAES block from another scope.")
        paths = ["/" + path.relative_to(self.root).as_posix() for path in desired if path.is_relative_to(self.root)]
        return install.managed_block((original or b"").decode(), "\n".join([SECTIONS[-1][0], *sorted(paths), SECTIONS[-1][1]]),
                                     *SECTIONS[-1]).encode()

    def ensure_scope_ownership(self, runtimes):
        if self.root is None:
            return
        global_scope = Scope(self.home, self.codex_home, self.claude_home, None)
        installed = global_scope.state_record()
        if installed and set(runtimes).intersection(installed["runtimes"]):
            raise ValueError("A selected runtime already loads HAES globally. Use global setup or remove that runtime from its global scope first.")
        if "codex" in runtimes and global_scope.read(global_scope.registration):
            raise ValueError("Codex already loads global HAES. Use global setup or an isolated Codex home.")

    def ensure_global_ownership(self, runtimes):
        if self.root is not None:
            return
        for path in self.home.glob("scopes/*/installation.json"):
            if path == self.manifest_path:
                continue
            state = load_json(self.read(path))
            shares_runtime = ("codex" in runtimes and state.get("codexHome") == str(self.codex_home)
                              or "claude" in runtimes and state.get("claudeHome") == str(self.claude_home))
            if state.get("root") and shares_runtime and set(runtimes).intersection(state["runtimes"]):
                raise ValueError("A selected runtime has a repository installation. Uninstall that scope before adding its global integration.")

    def install_plan(self, config, runtimes, models, package, *, mode, stage=False, legacy=None):
        prior = self.state_record()
        managed = mode == "managed"
        self.ensure_scope_ownership(runtimes)
        self.ensure_global_ownership(runtimes)
        legacy_origins = self.read_legacy_resources(legacy) if legacy else {}
        old_resources = (prior or {}).get("resources", {})
        observed = {}

        def read(path):
            if path not in observed:
                observed[path] = self.read(path)
            return observed[path]

        def baseline(path):
            if str(path) in old_resources:
                value = detach(path, read(path), old_resources[str(path)])
                # The registration describes active Managed integration. Its prior
                # bytes belong to rollback, even if an older CLI saved them as a baseline.
                return None if path == self.registration else value
            if legacy and path == self.registration:
                return None
            return legacy_origins[path] if path in legacy_origins else read(path)

        global_codex = self.root is None and "codex" in runtimes
        release_home = self.codex_home if managed and global_codex else self.home / "shared"
        component = "releases" if managed else "tooling"
        runtime = release_home / "haes-core" / component / install.VERSION / "router"
        tx.checked(runtime / "scripts" / "knowledge-graph.mjs", self.roots)
        previous = (prior or {}).get("codexHistory") or legacy
        if (prior and global_codex and prior.get("mode", "managed") == "managed"
                and (prior["version"] != install.VERSION or not managed)):
            registered = read(self.registration)
            if registered is not None:
                previous = load_json(registered)
        if managed and global_codex:
            install.ensure_router_tooling(self.codex_home, runtime.parent, None, previous)
        if stage:
            install.copy_release(release_home, package, resumable=True, native=not managed)
        # Plans read a verified source asset and never write a runtime cache before confirmation.
        assets = install.PACKAGE / "router" if not stage else runtime
        overlay = None
        overlay_path = (previous or {}).get("catalogOverlayPath")
        if managed and overlay_path and "codex" in runtimes:
            overlay_data = self.read(Path(overlay_path))
            if not overlay_data or sha256(overlay_data).hexdigest() != previous.get("catalogOverlaySha256"):
                raise ValueError("The personal Codex catalog overlay changed. Review it before migrating.")
            overlay = load_json(overlay_data)
        desired, codex_full = {}, False
        new_claude = {}
        if "codex" in runtimes:
            desired, codex_full = codex.render(home=self.codex_home, root=self.root, runtime=runtime, state=self.state,
                                               roles=config["bindings"]["codex"], models=models, overlay=overlay,
                                               read=baseline, assets=assets, preserve_nesting=bool(previous),
                                               previously_managed={*legacy_origins, *map(Path, old_resources)}, mode=mode)
        if "claude" in runtimes:
            new_claude = claude.render(home=self.claude_home, root=self.root, runtime=runtime, state=self.state,
                                       roles=config["bindings"]["claude"], read=baseline, mode=mode)
            desired.update(new_claude)
        if self.root:
            desired[self.exclude] = self.local_exclude(desired, baseline)
        if managed and global_codex:
            registration = {
                "schema": "haes-core-installation.v1", "version": install.VERSION,
                "distribution": "shared-cli", "runtimeRoot": str(runtime),
                "stateDir": str(self.codex_home / install.STATE_RELATIVE),
                "canonicalPackageSha256": sha256((install.PACKAGE / "manifest.json").read_bytes()).hexdigest(),
                "repositoryAdoptionAssetsSha256": package["runtimeHashes"]["scripts/repository-adoption-assets.json"],
                "managedFiles": {},
            }
            prior_release = previous.get("previousInstallation") if previous and previous["version"] == install.VERSION else previous
            if prior_release:
                registration["previousInstallation"] = prior_release
            if overlay_path:
                registration["catalogOverlayPath"] = overlay_path
                registration["catalogOverlaySha256"] = previous["catalogOverlaySha256"]
            desired[self.registration] = json_bytes(registration)
        changes = {}
        records = {}
        targets = set(map(Path, old_resources)) | desired.keys() | legacy_origins.keys()
        if legacy:
            targets.add(self.registration)
        for path in sorted(targets):
            before, after = baseline(path), desired[path] if path in desired else baseline(path)
            changes[path] = read(path), after
            if path in desired and before != after:
                owner = output_owner(path, after, new_claude)
                if owner["type"] == "section" and extract(before, owner) is not None and str(path) not in old_resources:
                    raise ValueError(f"Existing HAES instructions must be reviewed before setup: {path}")
                records[str(path)] = {"before": tx.pack(before), "after": tx.pack(after), "owner": owner}
        router_access = {name: ("none" if not managed else "full" if name == "codex" and codex_full
                                else "read-only") for name in runtimes}
        state = {"schema": FORMAT, "version": install.VERSION, "runtimeRoot": str(runtime), "mode": mode,
                 "runtimes": list(runtimes), "routerAccess": router_access,
                 "codexMode": ("full" if codex_full else "reduced") if managed and "codex" in runtimes else None,
                 "root": str(self.root) if self.root else None,
                 "codexHome": str(self.codex_home), "claudeHome": str(self.claude_home),
                 "resources": records, "codexHistory": previous}
        self.plan_state(changes, state, config)
        if any(before != after for before, after in changes.values()):
            old = {"state": tx.pack(self.read(self.manifest_path)), "config": tx.pack(self.read(self.config)),
                   "expectedConfig": tx.pack(json_bytes(config)), "legacy": {},
                   "registration": tx.pack(self.read(self.registration)) if legacy else None,
                   "registrationExpected": tx.pack(changes[self.registration][1]) if legacy else None}
            if legacy:
                for path in legacy_origins:
                    old["legacy"][str(path)] = {"restore": tx.pack(read(path)), "expected": tx.pack(changes[path][1])}
            changes[self.previous_path] = self.read(self.previous_path), json_bytes(old)
        return changes, state

    def plan_state(self, changes, state, config=None):
        changes[self.manifest_path] = self.read(self.manifest_path), json_bytes(state) if state else None
        if config is not None:
            changes[self.config] = self.read(self.config), json_bytes(config)

    def remove_plan(self, rollback=False):
        state = self.state_record()
        if not state:
            raise ValueError("This HAES scope has no shared CLI installation.")
        resources = state["resources"]
        changes = {}
        for name, record in resources.items():
            path = Path(name)
            current = self.read(path)
            changes[path] = current, detach(path, current, record)
        previous = None
        if rollback:
            source = self.read(self.previous_path)
            if not source:
                raise ValueError("This HAES scope has no previous configuration to roll back to.")
            checkpoint = load_json(source)
            previous = tx.unpack(checkpoint["state"])
            if previous:
                previous = load_json(previous)
                for name, record in previous["resources"].items():
                    path = Path(name)
                    current, detached = changes.get(path, (self.read(path), self.read(path)))
                    before, after = tx.unpack(record["before"]), tx.unpack(record["after"])
                    changes[path] = current, restore_resource(path, detached, before, after, record["owner"])
            for name, record in checkpoint["legacy"].items():
                path = Path(name)
                current, _ = changes.get(path, (self.read(path), None))
                if current != tx.unpack(record["expected"]):
                    raise ValueError(f"Legacy rollback would overwrite a changed file: {path}")
                changes[path] = current, tx.unpack(record["restore"])
            registration = tx.unpack(checkpoint["registration"])
            if registration is not None:
                current_registration = self.read(self.registration)
                if "registrationExpected" in checkpoint and current_registration != tx.unpack(checkpoint["registrationExpected"]):
                    raise ValueError("The Codex registration changed since migration. Review before restoring it.")
                changes[self.registration] = current_registration, registration
            current_config = self.read(self.config)
            if current_config != tx.unpack(checkpoint["expectedConfig"]):
                raise ValueError("The canonical preferences changed in another scope. Export them before resolving rollback.")
            changes[self.config] = current_config, tx.unpack(checkpoint["config"])
        self.plan_state(changes, previous)
        changes[self.previous_path] = self.read(self.previous_path), None
        return changes
