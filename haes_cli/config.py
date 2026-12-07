"""Versioned personal bindings and portable role validation."""

import json
import re
from copy import deepcopy
from pathlib import Path


RUNTIMES = ("codex", "claude")
EXECUTION_MODES = ("native", "managed")
ROLES = ("principal", "lead", "explorer", "implementer", "reviewer", "specialist", "escalation")
PRESETS = ("economy", "balanced", "quality", "custom")
EFFORTS = {
    "codex": ("low", "medium", "high", "xhigh", "max", "ultra"),
    "claude": ("low", "medium", "high", "xhigh", "max"),
}
SCHEMA = "haes-config.v1"
MODEL = re.compile(r"[a-z0-9][a-z0-9._:-]{0,79}", re.ASCII)
PRIVATE_PREFIXES = ("sk-", "ghp_", "github_pat_", "xoxb-", "xoxp-")
ROLE_DATA = Path(__file__).resolve().with_name("roles.json")


def json_bytes(data):
    return (json.dumps(data, ensure_ascii=True, sort_keys=True, indent=2) + "\n").encode()


def load_json(source):
    def unique(pairs):
        value = dict(pairs)
        if len(value) != len(pairs):
            raise ValueError("Duplicate JSON key.")
        return value

    return json.loads(source, object_pairs_hook=unique)


def role_data():
    return load_json(ROLE_DATA.read_bytes())


def binding(model=None, effort=None, mode=None, fallback="error", escalation="never"):
    return dict(mode=mode or ("fixed" if model else "inherited"), model=model,
                effort=effort, fallback=fallback, escalation=escalation)


def preset(name="balanced"):
    if name not in PRESETS:
        raise ValueError("Unknown profile.")
    roles = {role: binding() for role in ROLES}
    codex = deepcopy(roles)
    claude = deepcopy(roles)
    if name != "custom":
        profiles = role_data()["profiles"][name]
        for role, values in profiles["claude"].items():
            claude[role] = binding(*values)
        for role, values in profiles["codex"].items():
            codex[role] = binding(effort=values, mode="adaptive")
    return {"schema": SCHEMA, "profile": name, "profileVersion": 1,
            "bindings": {"codex": codex, "claude": claude}}


def validate(config):
    if (not isinstance(config, dict) or set(config) != {"schema", "profile", "profileVersion", "bindings"}
            or config["schema"] != SCHEMA or config["profile"] not in PRESETS or type(config["profileVersion"]) is not int
            or config["profileVersion"] != 1 or not isinstance(config["bindings"], dict)
            or set(config["bindings"]) != set(RUNTIMES)):
        raise ValueError("Invalid or unsupported HAES configuration schema.")
    for runtime, roles in config["bindings"].items():
        if not isinstance(roles, dict) or set(roles) != set(ROLES):
            raise ValueError(f"The {runtime} profile must define all seven roles.")
        for role, item in roles.items():
            prefix = f"{runtime}.{role}"
            if (not isinstance(item, dict) or set(item) != set(binding())
                    or item["mode"] not in ("fixed", "adaptive", "inherited")
                    or item["fallback"] not in ("error", "inherit", "escalate")
                    or item["escalation"] not in ("never", "unavailable", "critical")):
                raise ValueError(f"Invalid routing policy for {prefix}.")
            model, effort = item["model"], item["effort"]
            if model is not None and (not isinstance(model, str) or not MODEL.fullmatch(model)
                                      or model.startswith(PRIVATE_PREFIXES) or runtime == "codex" and ":" in model):
                raise ValueError(f"Invalid model identifier for {prefix}.")
            if effort is not None and effort not in EFFORTS[runtime]:
                raise ValueError(f"Unsupported effort for {prefix}.")
            if item["mode"] == "fixed" and not model:
                raise ValueError(f"A fixed binding requires a model for {prefix}.")
            if item["mode"] == "inherited" and model:
                raise ValueError(f"An inherited binding cannot select a model for {prefix}.")
            if role == "principal" and item["mode"] != "inherited":
                raise ValueError(f"{prefix} inherits the developer's native session.")
            escalation = roles["escalation"]
            if (item["fallback"] == "escalate" or item["escalation"] != "never") and (
                    role == "escalation" or not isinstance(escalation, dict) or not escalation.get("model")):
                raise ValueError(f"{prefix} requires a concrete escalation binding.")
    return config


def apply_overrides(config, overrides):
    updated = deepcopy(config)
    seen = set()
    for override in overrides:
        name, separator, value = override.partition("=")
        address = name.split(".")
        if (not separator or len(address) != 3 or address[0] not in RUNTIMES or address[1] not in ROLES
                or address[2] not in binding() or name in seen):
            raise ValueError("Use a unique --set runtime.role.field=value for each override.")
        runtime, role, field = address
        seen.add(name)
        updated["bindings"][runtime][role][field] = None if value == "" else value
    return validate(updated)


def validate_models(runtime, roles, models):
    """A native catalog validates selected pairs. An absent catalog leaves them unverified."""
    if not models:
        return
    by_model = {model["id"]: model["efforts"] for model in models}
    for role, item in roles.items():
        model, effort = item["model"], item["effort"]
        if not model or (model in by_model and (not effort or effort in by_model[model])):
            continue
        if model not in by_model and (item["fallback"] != "error" or item["escalation"] == "unavailable"):
            continue
        raise ValueError(f"The native catalog does not support the binding for {runtime}.{role}.")
