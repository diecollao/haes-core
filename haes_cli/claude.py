"""Render Claude Code configuration from HAES's canonical user config.

This module only plans files. The shared installer owns backups, conflicts,
transactional writes and rollback.
"""
from __future__ import annotations

import json
from pathlib import Path
import re
import shlex
from collections.abc import Callable

from .config import EFFORTS, ROLES, load_json, role_data
from .workflow import files as workflow_files
from .workflow import workflow as common_workflow


_EFFORTS = EFFORTS["claude"]
_MARKERS = {
    "claude_instructions": (
        "<!-- BEGIN HAES Core managed instructions -->",
        "<!-- END HAES Core managed instructions -->",
    ),
    "claude_global_instructions": (
        "<!-- BEGIN HAES Core managed global instructions -->",
        "<!-- END HAES Core managed global instructions -->",
    ),
}
_NATIVE_AGENT_ROLES = {
    "lead": "Engineering Lead",
    "explorer": "Explorer",
    "implementer": "Implementer",
    "reviewer": "Reviewer",
    "specialist": "Domain Specialist",
    "escalation": "Escalation Specialist",
}
_REVIEWER_TOOLS = "Read, Grep, Glob"


def capabilities() -> dict:
    """Describe adapter support and limits without probing or installing Claude."""
    return {
        "runtime": "claude",
        "detection": {"command": "claude", "versionFlag": "--version"},
        "configuration": "native-subagents-and-mcp",
        "nativeHierarchicalDelegation": "Claude Code supports nested subagents; HAES's native evidence and reservation contracts do not yet verify Claude lifecycle events.",
        "automaticScopeAuthorization": False,
        "independentNativeLifecycleProof": False,
        "roleBindings": "Configured roles are rendered as Claude aliases and agent frontmatter. Actual model availability depends on the account and organization.",
        "efforts": sorted(_EFFORTS),
        "modelDiscovery": False,
        "reasoningEffortDiscovery": False,
        "permissionPolicyManagement": False,
        "notes": [
            "The Principal model is inherited from the active Claude session.",
            "Router lifecycle records must not be treated as independently verified Claude native evidence.",
            "Native tool, permission and organization controls remain under Claude Code.",
        ],
    }


def validate_roles(roles: dict) -> None:
    """Reject malformed or unsupported Claude role configuration."""
    if not isinstance(roles, dict):
        raise ValueError("Claude roles must be an object.")
    unknown = set(roles) - set(ROLES)
    if unknown:
        raise ValueError(f"Unknown HAES roles: {', '.join(sorted(unknown))}")

    for role_name, role in roles.items():
        if not isinstance(role, dict):
            raise ValueError(f"HAES role {role_name} must be an object.")
        mode = role.get("mode")
        if mode not in {"fixed", "adaptive", "inherited"}:
            raise ValueError(f"HAES role {role_name} requires fixed, adaptive or inherited mode.")
        model = role.get("model")
        effort = role.get("effort")
        if model is not None and (not isinstance(model, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}", model)):
            raise ValueError(f"HAES role {role_name} has an invalid model identifier.")
        if effort is not None and effort not in _EFFORTS:
            raise ValueError(f"Claude Code does not support effort {effort!r} for HAES role {role_name}.")
        if mode == "fixed" and not model:
            raise ValueError(f"Fixed HAES role {role_name} requires a model.")
        if mode == "inherited" and model:
            raise ValueError(f"Inherited HAES role {role_name} cannot set a model.")
        fallback = role.get("fallback")
        if fallback is not None and not isinstance(fallback, (str, dict)):
            raise ValueError(f"HAES role {role_name} fallback must be a model name or role binding.")
        escalation = role.get("escalation")
        if escalation is not None and not isinstance(escalation, (str, dict, bool)):
            raise ValueError(f"HAES role {role_name} escalation must be a model name, role binding or boolean.")
        for policy_name, policy_value in (("fallback", fallback), ("escalation", escalation)):
            if isinstance(policy_value, dict):
                policy_model = policy_value.get("model")
                policy_effort = policy_value.get("effort")
                if policy_model is not None and (
                    not isinstance(policy_model, str)
                    or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}", policy_model)
                ):
                    raise ValueError(f"HAES role {role_name} has an invalid {policy_name} model identifier.")
                if policy_effort is not None and policy_effort not in _EFFORTS:
                    raise ValueError(f"Claude Code does not support {policy_name} effort {policy_effort!r}.")
                if not policy_model:
                    raise ValueError(f"HAES role {role_name} {policy_name} requires a model.")


def _merge_managed_section(existing: str, rendered: str, marker_key: str) -> str:
    begin, end = _MARKERS[marker_key]
    count_begin, count_end = existing.count(begin), existing.count(end)
    if count_begin != count_end or count_begin > 1:
        raise ValueError(f"Conflicting HAES managed markers in {marker_key}.")
    if not count_begin:
        return f"{existing.rstrip()}\n\n{rendered}\n" if existing.strip() else f"{rendered}\n"
    start = existing.index(begin)
    finish = existing.index(end) + len(end)
    return existing[:start] + rendered + existing[finish:]


def _role_agent(role_name: str, role: dict) -> str | None:
    if role_name not in _NATIVE_AGENT_ROLES or (role_name == "escalation" and not role.get("model")):
        return None
    title = _NATIVE_AGENT_ROLES[role_name]
    slug = "haes-" + role_name
    definition = role_data()["roles"][role_name]
    description = definition["description"]
    lines = [f"---", f"name: {slug}", f"description: {description}"]
    if role.get("model"):
        lines.append("model: " + json.dumps(role["model"], ensure_ascii=True))
    if role.get("effort"):
        lines.append("effort: " + str(role["effort"]))
    if role_name == "reviewer":
        lines.append(f"tools: [{_REVIEWER_TOOLS}]")
    lines += ["---", "", f"# {title}", "", definition["instructions"], ""]
    if role_name == "reviewer":
        lines += [
            "Inspect the assigned candidate and report findings with exact paths and line numbers.",
            "Use read-only tools. Do not edit files, spawn agents or make permission changes.",
        ]
    elif role_name == "explorer":
        lines += [
            "Read the relevant repository index, architecture and tests first.",
            "Return verified findings, exact paths, symbols, tests and uncertainties. Do not edit files.",
        ]
    elif role_name == "lead":
        lines += [
            "Read repository guidance and the knowledge index before technical work.",
            "Plan dependencies and disjoint owned paths before delegation. Verify source and tests directly.",
            "Integrate changes, update affected source-of-truth documentation and report checks, limits and findings.",
            "Use native worktree isolation for disjoint implementation where supported and appropriate. Keep ownership and publication checks in the delivery evidence.",
            "Use the installed local knowledge tools and follow the active HAES execution mode.",
            "Distinguish direct native observations from unverified identities and lifecycle reports.",
        ]
    elif role_name == "implementer":
        lines += [
            "Work only within the delegated files and acceptance criteria.",
            "Run the requested focused checks and report paths, evidence and unresolved issues.",
        ]
    else:
        lines += [
            "Review the assigned work within your domain and cite exact paths and tests.",
            "Report uncertainties explicitly. Do not claim runtime capabilities without direct evidence.",
        ]
    return "\n".join(lines) + "\n"


def _managed_claude_instructions(roles: dict, *, mode: str, router_access: str,
                                 global_scope: bool = False) -> str:
    lead = roles.get("lead", {})
    lead_name = "haes-lead" if lead else "the configured engineering Lead"
    marker = _MARKERS["claude_global_instructions" if global_scope else "claude_instructions"]
    role_lines = ["## Claude role policy", ""]
    for name in ROLES:
        role = roles.get(name)
        if not role:
            continue
        binding = f"{role['mode']} routing"
        if role.get("model"):
            binding += f" using {role['model']}"
        if role.get("effort"):
            binding += f" at {role['effort']} effort"
        for policy_name in ("fallback", "escalation"):
            value = role.get(policy_name)
            if isinstance(value, dict):
                value = value["model"] + (f"/{value['effort']}" if value.get("effort") else "")
            if value:
                binding += f"; {policy_name} {value}"
        role_lines.append(f"- {name.capitalize()}: {binding}.")
    shared = common_workflow(mode, "claude", router_access)
    appendix = [
        "## Claude role policy",
        "",
        *role_lines,
        "",
        "Role model bindings are preferences rendered into Claude Code agents. Claude Code and the active account determine which model and effort are available; verify the selected binding in the native runtime.",
        "",
        "Claude's permission rules, organization policies and sandbox controls remain native to Claude Code. This managed block does not configure them.",
    ]
    if mode == "managed":
        appendix.extend([
            "",
            "## Evidence limits",
            "",
            "The current HAES router validates native provenance and lifecycle from Codex storage. It cannot validate Claude Code user-message provenance, native subagent identity, closure or worktree activity.",
            "Do not submit Claude activity as verified Codex evidence. Mark any router identity or native lifecycle claims unverified, and stop before actions that require a native proof the router cannot obtain.",
            "The local router exposes read-only checks only. Run reduced-capability workflow when native proof is required.",
        ])
    else:
        appendix.extend([
            "",
            "Claude Code runs HAES without a task-router MCP registration. Do not attempt router checks or claim its contracts as verified evidence.",
            "Use native runtime evidence available in this session, and clearly state when an action cannot be independently verified.",
        ])
    return "\n".join([
        marker[0],
        "## HAES Core workflow for Claude Code",
        "",
        "Use Claude Code's active session as the Principal. Preserve its manually selected model.",
        f"Use {lead_name} for material engineering requests when that agent is installed.",
        "Use native Claude Code subagents for bounded work and independent review when the installed version supports them.",
        "Start with this repository's guidance and knowledge index.",
        "",
        shared,
        "",
        *appendix,
        marker[1],
    ])


def _mcp_server(runtime: Path, state: Path, catalog: Path) -> dict:
    executable = "node"
    command = runtime / "dist" / "index.js"
    return {
        "command": executable,
        "args": [str(command)],
        "env": {
            "TASK_ROUTER_RUNTIME": "claude",
            "TASK_ROUTER_DATA_DIR": str(state / "task-router" / "data-haes-v2"),
            "TASK_ROUTER_CATALOG_PATH": str(catalog),
            "TASK_ROUTER_REQUIRE_HAES": "1",
            "TASK_ROUTER_LIVE_ENABLED": "0",
            "TASK_ROUTER_BILLING_APPROVED": "0",
        },
    }


def check_router_conflicts(servers):
    for name, current in servers.items():
        env = current.get("env") if isinstance(current, dict) else None
        if (name in {"haes-task-router", "task-router", "task_router"}
                or isinstance(env, dict) and "TASK_ROUTER_CATALOG_PATH" in env):
            raise ValueError("Existing Claude task-router registration differs. Review it before setup.")


def _add_router(servers, server):
    check_router_conflicts(servers)
    servers["haes-task-router"] = server


def owned_json(path: Path, home: Path, root: Path | None) -> tuple[tuple[str, ...], ...]:
    """Return paths owned by this adapter for managed-section drift handling."""
    del home
    if root is None and path.name == "settings.json":
        return (("hooks", "SessionStart"),)
    if root is not None and path == root / ".claude" / "settings.json":
        return (("hooks", "SessionStart"),)
    if root is not None and path == root / ".mcp.json":
        return (("mcpServers", "haes-task-router"),)
    return (("mcpServers", "haes-task-router"),)


def _read_bytes(path: Path) -> bytes | None:
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return None


def _read_text(path: Path, read: Callable[[Path], bytes | None]) -> str:
    value = read(path)
    return value.decode("utf-8") if value is not None else ""


def _managed_hook_json(existing: dict, hook_script: Path) -> dict:
    settings = dict(existing)
    events = settings.setdefault("hooks", {})
    if not isinstance(events, dict):
        raise ValueError("Existing Claude settings hooks must be an object.")
    start_hooks = events.setdefault("SessionStart", [])
    if not isinstance(start_hooks, list):
        raise ValueError("Existing Claude SessionStart hooks must be an array.")
    command = "node " + shlex.quote(hook_script.as_posix())
    managed = {"matcher": "startup|resume|clear|compact", "hooks": [{"type": "command", "command": command}]}
    existing_managed = [entry for entry in start_hooks if is_managed_session_hook(entry)]
    if existing_managed and existing_managed != [managed]:
        raise ValueError("Existing HAES Claude SessionStart hook differs; review it before updating.")
    if not existing_managed:
        start_hooks.append(managed)
    return settings


def is_managed_session_hook(entry: object) -> bool:
    """Identify the one static HAES SessionStart hook for safe list ownership."""
    if not isinstance(entry, dict) or entry.get("matcher") != "startup|resume|clear|compact":
        return False
    hooks = entry.get("hooks")
    if not isinstance(hooks, list) or len(hooks) != 1 or not isinstance(hooks[0], dict):
        return False
    command = hooks[0].get("command")
    if hooks[0].get("type") != "command" or not isinstance(command, str):
        return False
    try:
        parts = shlex.split(command)
    except ValueError:
        return False
    return len(parts) == 2 and parts[0] == "node" and parts[1].endswith("/haes-claude-session-start.mjs")


def render(*, home: Path, root: Path | None, runtime: Path, state: Path, roles: dict,
           read: Callable[[Path], bytes | None] = _read_bytes, mode: str = "native") -> dict[Path, bytes]:
    """Return Claude Code install files, without applying any filesystem changes."""
    validate_roles(roles)
    if mode not in {"native", "managed"}:
        raise ValueError("Claude adapter mode must be native or managed.")
    home, runtime, state = home.expanduser().absolute(), runtime.expanduser().absolute(), state.expanduser().absolute()
    if root is not None:
        root = root.expanduser().absolute()
    outputs: dict[Path, bytes] = {}
    router_access = "none" if mode == "native" else "read-only"
    instructions = _managed_claude_instructions(roles, mode=mode, router_access=router_access,
                                                global_scope=root is None)

    if root is None:
        user_instructions = home / ".claude" / "CLAUDE.md"
        current_instructions = _read_text(user_instructions, read)
        outputs[user_instructions] = _merge_managed_section(current_instructions, instructions, "claude_global_instructions").encode("utf-8")
        if mode == "managed":
            mcp_path = home / ".claude.json"
            mcp_data = read(mcp_path)
            mcp = load_json(mcp_data) if mcp_data is not None else {}
            if not isinstance(mcp, dict):
                raise ValueError("Existing ~/.claude.json must be a JSON object.")
            servers = mcp.setdefault("mcpServers", {})
            if not isinstance(servers, dict):
                raise ValueError("Existing ~/.claude.json mcpServers must be an object.")
            server = _mcp_server(runtime, state, runtime / "config" / "runtime-catalog.json")
            _add_router(servers, server)
            outputs[mcp_path] = (json.dumps(mcp, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
        if mode == "managed":
            settings_path = home / ".claude" / "settings.json"
            settings_data = read(settings_path)
            settings = load_json(settings_data) if settings_data is not None else {}
            if not isinstance(settings, dict):
                raise ValueError("Existing Claude settings.json must be a JSON object.")
            hook = runtime / "scripts" / "haes-claude-session-start.mjs"
            settings = _managed_hook_json(settings, hook)
            outputs[settings_path] = (json.dumps(settings, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
        agent_dir = home / ".claude" / "agents"
    else:
        instructions_path = root / "CLAUDE.local.md"
        current_instructions = _read_text(instructions_path, read)
        outputs[instructions_path] = _merge_managed_section(current_instructions, instructions, "claude_instructions").encode("utf-8")
        if mode == "managed":
            mcp_path = root / ".mcp.json"
            mcp_data = read(mcp_path)
            mcp = load_json(mcp_data) if mcp_data is not None else {}
            if not isinstance(mcp, dict):
                raise ValueError("Existing project .mcp.json must be a JSON object.")
            servers = mcp.setdefault("mcpServers", {})
            if not isinstance(servers, dict):
                raise ValueError("Existing project .mcp.json mcpServers must be an object.")
            server = _mcp_server(runtime, state, runtime / "config" / "runtime-catalog.json")
            _add_router(servers, server)
            outputs[mcp_path] = (json.dumps(mcp, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
        if mode == "managed":
            settings_path = root / ".claude" / "settings.json"
            settings_data = read(settings_path)
            settings = load_json(settings_data) if settings_data is not None else {}
            if not isinstance(settings, dict):
                raise ValueError("Existing project Claude settings.json must be a JSON object.")
            hook = runtime / "scripts" / "haes-claude-session-start.mjs"
            settings = _managed_hook_json(settings, hook)
            outputs[settings_path] = (json.dumps(settings, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
        agent_dir = root / ".claude" / "agents"

    for role_name, role in roles.items():
        content = _role_agent(role_name, role)
        if content is None:
            continue
        target = agent_dir / f"haes-{role_name}.md"
        existing = read(target)
        if existing is not None and existing != content.encode("utf-8"):
            raise ValueError(f"Existing Claude agent differs and must be reviewed: {target}")
        outputs[target] = content.encode("utf-8")
    for relative, content in workflow_files("claude", mode, router_access).items():
        if relative.startswith("skills/"):
            # Preserve the Claude invocation used by existing installations.
            target = agent_dir.parent / "skills" / "haes-engineering" / "SKILL.md"
            content = content.replace(b"\nname: decision-driven-engineering\n", b"\nname: haes-engineering\n", 1)
        else:
            target = agent_dir.parent / "haes-core" / relative
        existing = read(target)
        if existing is None or existing == content:
            outputs[target] = content
    return outputs
