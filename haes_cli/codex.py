"""Codex configuration, native model discovery, and legacy preference import."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tomllib

import install
from .config import EFFORTS, binding, json_bytes, load_json, role_data
from .workflow import files as workflow_files


NAMES = {"lead": "engineering_lead", "explorer": "explorer", "implementer": "worker",
         "reviewer": "haes_reviewer", "specialist": "haes_specialist", "escalation": "haes_escalation"}
PAYLOAD = install.PACKAGE / "payload" / "codex"


def toml_string(value):
    return json.dumps(value, ensure_ascii=False)


def discover(home):
    executable = shutil.which("codex")
    node = shutil.which("node")
    if not executable:
        return {"installed": False, "models": [], "catalog": "unavailable"}
    result = {"installed": True, "models": [], "catalog": "manual"}
    try:
        version = subprocess.run([executable, "--version"], capture_output=True, text=True, timeout=4, check=True)
        result["version"] = version.stdout.strip()
        if not node:
            return result
        probe = install.PACKAGE / "router" / "scripts" / "haes-codex-models.mjs"
        native = subprocess.run([node, str(probe), executable], capture_output=True, timeout=10, check=True,
                                env={**os.environ, "CODEX_HOME": str(home)})
        models = load_json(native.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        return result
    result.update(models=models, catalog="native" if models else "manual")
    return result


def migrate_preferences(home, config, legacy, read):
    if not legacy:
        return
    roles = config["bindings"]["codex"]
    for role, name in NAMES.items():
        raw = read(home / "agents" / f"{name}.toml")
        if raw:
            prior = tomllib.loads(raw.decode("utf-8"))
            model, effort = prior.get("model"), prior.get("model_reasoning_effort")
            roles[role] = binding(model, effort)
    preferences = tomllib.loads((read(home / "config.toml") or b"").decode("utf-8"))
    roles["principal"] = binding(effort=preferences.get("model_reasoning_effort")
                                 if preferences.get("model_reasoning_effort") in EFFORTS["codex"] else None)


def resolved(item, models, escalation):
    model, effort = item["model"], item["effort"]
    by_model = {entry["id"]: entry for entry in models}
    if not model and item["mode"] == "adaptive" and models:
        options = [entry for entry in models if effort is None or effort in entry["efforts"]]
        selected = next((entry for entry in options if entry.get("default")), None)
        selected = selected or (options[0] if options else None)
        if selected:
            model = selected["id"]
            effort = effort or selected["defaultEffort"]
    if model and models and model not in by_model:
        if item["fallback"] == "escalate" or item["escalation"] == "unavailable":
            return resolved(escalation, models, {})
        if item["fallback"] == "inherit":
            return None, None
        raise ValueError("A configured Codex model is unavailable. Choose a supported model or an explicit fallback.")
    if model and not effort and model in by_model:
        effort = by_model[model]["defaultEffort"]
    return model, effort


def catalog_for(runtime, roles, models, overlay, preserve_nesting):
    base = load_json((runtime / "config" / "runtime-catalog.json").read_bytes())
    if overlay is not None:
        base.update(overlay)
    chosen = {role: resolved(item, models, roles["escalation"]) for role, item in roles.items() if role != "principal"}
    lead_model, lead_effort = chosen["lead"]
    entries = {item["id"]: item["efforts"] for item in base["models"]} if not models else {
        item["id"]: item["efforts"] for item in models
    }
    if not models:
        for model, effort in chosen.values():
            if model and effort:
                entries[model] = list(dict.fromkeys([*entries.get(model, []), effort]))
    if models:
        specialists = []
        for item in base["specialists"]:
            if item.get("model") and (item["model"] not in entries
                                      or item.get("effort") and item["effort"] not in entries[item["model"]]):
                if overlay is not None:
                    raise ValueError("A personal Codex specialist binding is unavailable in the native catalog.")
                item = {key: value for key, value in item.items() if key not in {"model", "effort", "fixedBinding"}}
            specialists.append(item)
        base["specialists"] = specialists
    for role, roster_id, agent_role in (
        ("reviewer", "haes_reviewer", "reviewer"), ("specialist", "haes_specialist", "project_specialist"),
    ):
        model, effort = chosen[role]
        if model and effort:
            remainder = [item for item in base["specialists"] if item["id"] != roster_id]
            base["specialists"] = [{"id": roster_id, "role": agent_role, "model": model,
                                    "effort": effort, "fixedBinding": True}, *remainder]
    base["models"] = [{"id": model, "efforts": efforts} for model, efforts in entries.items()]
    base["source"] = "codex_model_list" if models else "local_bindings_native_availability_unverified"
    base["runtime"].pop("primaryModel", None)
    base["runtime"].pop("primaryEffort", None)
    if not preserve_nesting:
        base["runtime"]["nestedSupportVerified"] = False
    full = bool(lead_model and lead_effort)
    if full:
        policy = {"lead": {"model": lead_model, "effort": lead_effort}}
        escalation = roles["lead"]["escalation"] == "critical"
        fallback_model, fallback_effort = chosen["escalation"]
        if escalation and fallback_model and fallback_effort:
            if EFFORTS["codex"].index(fallback_effort) < EFFORTS["codex"].index(lead_effort):
                raise ValueError("Codex escalation effort must be at least the configured Lead effort.")
            policy["escalation"] = {"model": fallback_model, "effort": fallback_effort}
        base["haesRolePolicy"] = policy
    else:
        base.pop("haesRolePolicy", None)
    return base, chosen, full


def render(*, home, root, runtime, state, roles, models, overlay, read, assets=None,
           preserve_nesting=False, previously_managed=(), mode="native"):
    if mode not in {"native", "managed"}:
        raise ValueError("Codex adapter mode must be native or managed.")
    paths = {}
    native = home if root is None else root / ".codex"
    instructions = home if root is None else root
    if mode == "managed":
        catalog, chosen, full = catalog_for(assets or runtime, roles, models, overlay, preserve_nesting)
        catalog_path = state / "codex-catalog.json"
        paths[catalog_path] = json_bytes(catalog)
    else:
        full = False
        chosen = {
            role: resolved(item, models, roles["escalation"])
            for role, item in roles.items() if role != "principal"
        }
    if models:
        paths[state / "codex-model-discovery.json"] = json_bytes(models)
    if mode == "managed":
        native_config = native / "config.toml"
        original = (read(native_config) or b"").decode("utf-8")
        servers = tomllib.loads(original).get("mcp_servers", {})
        if {"task-router", "task_router"}.intersection(servers):
            raise ValueError("An unmanaged Codex task-router registration exists. Resolve the conflict or use an isolated home.")
        env = {
            "TASK_ROUTER_RUNTIME": "codex" if full else "codex-reduced",
            "TASK_ROUTER_DATA_DIR": str(state / "codex-data"),
            "TASK_ROUTER_CATALOG_PATH": str(catalog_path),
            "TASK_ROUTER_REQUIRE_HAES": "1",
            "TASK_ROUTER_LIVE_ENABLED": "0",
            "TASK_ROUTER_BILLING_APPROVED": "0",
            "TASK_ROUTER_WORKTREE_ROOT": str(state / "worktrees"),
        }
        if full:
            env["TASK_ROUTER_CODEX_HOME"] = str(home)
            if root is None:
                env["TASK_ROUTER_DATA_DIR"] = str(home / install.STATE_RELATIVE)
                env["TASK_ROUTER_PREVIOUS_DATA_DIR"] = str(home / install.LEGACY_CORE_STATE_RELATIVE)
        block = [
            install.BEGIN, "[mcp_servers.task-router]", f"command = {toml_string(shutil.which('node') or 'node')}",
            f"args = [{toml_string(str(runtime / 'dist' / 'index.js'))}]", "startup_timeout_sec = 30",
            "", "[mcp_servers.task-router.env]",
            *(f"{name} = {toml_string(value)}" for name, value in env.items()), install.END,
        ]
        paths[native_config] = install.managed_block(original, "\n".join(block)).encode()
    router_access = "none" if mode == "native" else "full" if full else "read-only"
    common = workflow_files("codex", mode, router_access)
    for relative, content in common.items():
        if relative.startswith("skills/"):
            skill_root = home / "skills" if root is None else root / ".agents" / "skills"
            target = skill_root / relative.removeprefix("skills/")
        else:
            target = instructions / relative
        if relative in {"AGENTS.md", "AGENT_ROUTING.md"}:
            begin, end = (install.AGENT_BEGIN, install.AGENT_END) if relative == "AGENTS.md" else (
                install.ROUTING_BEGIN, install.ROUTING_END
            )
            text = content.decode("utf-8")
            if begin not in text:
                text = f"{begin}\n{text.rstrip()}\n{end}"
            block = text[text.index(begin):text.index(end) + len(end)]
            paths[target] = install.managed_block((read(target) or b"").decode(), block, begin, end).encode()
        else:
            existing = read(target)
            if existing is None or existing == content or target in previously_managed:
                paths[target] = content
    roles_source = role_data()["roles"]
    for role, name in NAMES.items():
        if role == "escalation" and not chosen[role][0]:
            continue
        target = native / "agents" / f"{name}.toml"
        model, effort = chosen[role]
        data = roles_source[role]
        lines = [f"name = {json.dumps(name)}", f"description = {json.dumps(data['description'])}"]
        if model is not None:
            lines.append(f"model = {json.dumps(model)}")
        if effort is not None:
            lines.append(f"model_reasoning_effort = {json.dumps(effort)}")
        lines.append(f"developer_instructions = {json.dumps(data['instructions'])}")
        content = ("\n".join(lines) + "\n").encode()
        existing = read(target)
        if existing is not None and existing != content and target not in previously_managed:
            if role == "lead":
                raise ValueError("The existing Codex Engineering Lead is unmanaged. Review it before enabling HAES routing.")
            continue
        paths[target] = content
    skill_root = home / "skills" if root is None else root / ".agents" / "skills"
    for source in sorted((PAYLOAD / "skills").rglob("*")):
        if not source.is_file():
            continue
        if source.relative_to(PAYLOAD / "skills").as_posix() == "decision-driven-engineering/SKILL.md":
            continue
        target = skill_root / source.relative_to(PAYLOAD / "skills")
        content = source.read_bytes()
        if read(target) in (None, content) or target in previously_managed:
            paths[target] = content
    if root is None:
        guard = Path("supermemory/remote-memory-guard.cjs")
        target = home / guard
        content = (PAYLOAD / guard).read_bytes()
        if read(target) in (None, content) or target in previously_managed:
            paths[target] = content
    return paths, full
