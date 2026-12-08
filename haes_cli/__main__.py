"""One terminal interface for the HAES package on all platforms."""

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import install
from . import claude, codex, transaction as tx
from .config import EFFORTS, EXECUTION_MODES, PRESETS, ROLES, RUNTIMES, apply_overrides, json_bytes, load_json, preset, validate, validate_models
from .installation import Scope, detach


LOCAL_TOOLS = ("init", "graph", "worktree")
GRAPH_ACTIONS = ("find", "domain", "node", "related", "impact", "validate", "export")


def choose(prompt, options, default):
    answer = input(f"{prompt} ({'/'.join(options)}) [{default}] ").strip().lower() or default
    if answer not in options:
        raise ValueError(f"Choose one of {', '.join(options)}.")
    return answer


def emit(value, structured):
    if structured or isinstance(value, (dict, list)):
        print(json_bytes(value).decode(), end="")
    else:
        print(value)


def home(option, environment, fallback):
    return Path(option or os.environ.get(environment) or fallback).expanduser()


def arguments():
    parser = argparse.ArgumentParser(prog="haes", description="Install and configure HAES Core for Codex and Claude Code.")
    parser.add_argument("command", choices=("setup", "config", "agents", "status", "update", "doctor",
                                            "rollback", "uninstall", *LOCAL_TOOLS))
    parser.add_argument("action", nargs="?")
    parser.add_argument("values", nargs="*", help="Search text or paths for the knowledge graph.")
    parser.add_argument("--runtime", choices=(*RUNTIMES, "both"))
    parser.add_argument("--mode", choices=EXECUTION_MODES, help="Choose Native or Managed execution for this installation scope.")
    runtime_filter = parser.add_mutually_exclusive_group()
    runtime_filter.add_argument("--codex", action="store_true", help="Show Codex role configuration.")
    runtime_filter.add_argument("--claude", action="store_true", help="Show Claude role configuration.")
    parser.add_argument("--scope", choices=("global", "repository"))
    parser.add_argument("--root", type=Path, help="Repository directory. Defaults to the calling directory.")
    parser.add_argument("--haes-home", type=Path)
    parser.add_argument("--codex-home", type=Path)
    parser.add_argument("--claude-home", type=Path, help="Account home containing .claude and .claude.json.")
    parser.add_argument("--profile", choices=PRESETS)
    parser.add_argument("--set", action="append", default=[], metavar="RUNTIME.ROLE.FIELD=VALUE")
    parser.add_argument("--file", type=Path, help="Configuration import file. Export writes to stdout.")
    parser.add_argument("--discover", action="store_true", help="Ask the installed Codex App Server for its current model catalog.")
    parser.add_argument("--yes", action="store_true", help="Apply the displayed plan without an interactive prompt.")
    parser.add_argument("--dry-run", action="store_true", help="Describe the plan without changing files.")
    parser.add_argument("--json", action="store_true", help="Return structured status or plan output.")
    parser.add_argument("--recover", action="store_true", help="Restore or finalize an interrupted transaction for this scope.")
    parser.add_argument("--selection", type=Path, help="Reviewed knowledge-index selection file for init.")
    parser.add_argument("--plan-fingerprint")
    parser.add_argument("--worktree", type=Path)
    parser.add_argument("--remote")
    parser.add_argument("--ref")
    parser.add_argument("--inactive", action="store_true", help="Confirm that the worktree owner has finished and the checkout is inactive.")
    parser.add_argument("--native-approval", action="store_true")
    parser.add_argument("--native-request", metavar="MESSAGE_ID",
                        help="Authorize Managed Codex adoption from an observed request in the active chat.")
    parser.add_argument("--inspect-native-request", action="store_true",
                        help="Include the eligible native request reference in a Managed adoption plan.")
    parser.add_argument("--personal-project", action="store_true",
                        help="Confirm the selected checkout is within the user's requested personal-project scope.")
    parser.add_argument("--version", action="version", version=install.VERSION)
    args = parser.parse_intermixed_args()
    actions = {"config": ("show", "export", "import"), "init": ("plan", "apply", "update"),
               "graph": GRAPH_ACTIONS, "worktree": ("plan", "apply")}
    if args.action and args.action not in actions.get(args.command, ()):
        parser.error("Action does not apply to this command.")
    if (args.native_request or args.inspect_native_request or args.personal_project) and args.command != "init":
        parser.error("Native repository request options apply to init.")
    if args.values and args.command != "graph":
        parser.error("Extra positional values only apply to the knowledge graph.")
    if args.mode and (args.command not in ("setup", "update", "config") or args.action):
        parser.error("--mode applies to setup, update, or config without a subcommand.")
    if args.command == "config" and args.action == "import" and not args.file:
        parser.error("config import requires --file.")
    return args


def caller_path(path):
    path = Path(path) if path else Path(".")
    if path.is_absolute():
        return path
    return Path(os.environ.get("HAES_CALLER_CWD", os.getcwd())) / path


def discovery(scope, native):
    codex_result = codex.discover(scope.codex_home) if native else {
        "installed": bool(shutil.which("codex")), "catalog": "not-probed", "models": [],
    }
    claude_result = claude.capabilities()
    binary = shutil.which("claude")
    claude_result["installed"] = bool(binary)
    if native and binary:
        try:
            version = subprocess.run([binary, "--version"], capture_output=True, text=True, timeout=4, check=True)
            claude_result["version"] = version.stdout.strip()
        except (OSError, subprocess.SubprocessError):
            pass
    return {"codex": codex_result, "claude": claude_result}


def wizard(options, config):
    if "codex" in options:
        codex_models = options["codex"]["models"]
        if codex_models:
            print("Codex models reported by the native runtime:")
            for model in codex_models:
                print(f"  {model['id']} ({', '.join(model['efforts'])})")
        else:
            print("Codex's model catalog is unavailable. Enter a known binding or inherit the native model.")
    if "claude" in options:
        print("Claude Code aliases include haiku, sonnet and opus. Availability depends on your account.")
    if choose("Customize individual roles", ("yes", "no"), "no") == "no":
        return config
    for runtime in options:
        roles = config["bindings"][runtime]
        for role in ROLES:
            if role == "principal":
                continue
            item = roles[role]
            label = item["model"] or item["mode"]
            selection = input(f"{runtime}.{role} model [{label}] (inherit or a model ID) ").strip().lower()
            if not selection:
                continue
            if selection == "inherit":
                item.update(model=None, effort=None, mode="inherited", fallback="error", escalation="never")
                continue
            item.update(model=selection, mode="fixed")
            effort = input(f"{runtime}.{role} effort ({'/'.join(EFFORTS[runtime])}) [{item['effort'] or 'native default'}] ").strip()
            item["effort"] = effort or item["effort"]
    return validate(config)


def inspect(scope, installed):
    mode = installed.get("mode", "managed") if installed else None
    access = {}
    if installed:
        access = installed.get("routerAccess", {
            name: "full" if name == "codex" and installed.get("codexMode") == "full" else "read-only"
            for name in installed["runtimes"]
        })
    result = {"scope": str(scope.root) if scope.root else "global", "version": installed["version"] if installed else None,
              "runtimeRoot": installed["runtimeRoot"] if installed else None, "runtimes": installed["runtimes"] if installed else [],
              "mode": mode, "routerAccess": access,
              "codexMode": installed.get("codexMode") if installed else None, "pendingTransaction": bool(tx.pending(scope.journal, scope.roots)),
              "conflicts": []}
    if installed:
        for name, item in installed["resources"].items():
            path = Path(name)
            try:
                detach(path, scope.read(path), item)
            except (OSError, ValueError):
                result["conflicts"].append(name)
        runtime = Path(installed["runtimeRoot"])
        if installed["version"] == install.VERSION:
            package = install.read_manifest()
            result["runtimeIntegrity"] = "verified"
            hashes = package["nativeRuntimeHashes"] if mode == "native" else package["runtimeHashes"]
            for relative, digest in hashes.items():
                target = tx.checked(runtime / relative, scope.roots)
                if not target.is_file() or install.sha(target.read_bytes()) != digest:
                    result["runtimeIntegrity"] = "drift"
                    result["conflicts"].append(str(target))
        else:
            result["runtimeIntegrity"] = "use-matching-release-to-verify"
    return result


def installed_script(scope, runtime, name):
    # Node resolves linked parent directories when it loads an ES module.
    script = tx.checked(Path(runtime) / "scripts" / name, scope.roots)
    return str(script.resolve(strict=True))


def initialize(args, scope, installed):
    root = caller_path(args.root)
    apply = args.action in ("apply", "update") and not args.dry_run
    node = shutil.which("node")
    if not node:
        raise ValueError("Node.js is required for repository initialization.")
    native = bool(os.environ.get("CODEX_SESSION_ID") or os.environ.get("CODEX_THREAD_ID"))
    registered = scope.read(scope.registration)
    if args.runtime != "claude" and registered and (not installed or installed.get("mode", "managed") == "managed"):
        registration = load_json(registered)
        script = installed_script(scope, registration["runtimeRoot"], "haes-repository.mjs")
        operation = ("update" if args.action == "update" else "init") if apply else "plan"
        command = [node, script, operation, "--root", str(root), "--codex-home", str(scope.codex_home)]
        if args.inspect_native_request:
            command.append("--inspect-native-request")
        if args.personal_project:
            command.append("--personal-project")
        if args.native_request and (not apply or args.yes or args.native_approval):
            raise ValueError("Use --native-request by itself on Managed init apply or init update.")
        if apply:
            if not (args.native_request or args.native_approval or args.yes and not native):
                raise ValueError("Use --native-request or --native-approval in Codex, or --yes outside a native session.")
            if (operation == "init" or args.native_request) and not args.plan_fingerprint:
                raise ValueError("Use the reviewed plan fingerprint for this repository operation.")
            if args.plan_fingerprint:
                command += ["--plan-fingerprint", args.plan_fingerprint]
            if args.native_request:
                command += ["--native-request", args.native_request]
            else:
                command += ["--native-approval" if args.native_approval else "--approved"]
            if args.selection:
                command += ["--selection", str(caller_path(args.selection))]
                if not args.native_approval and not args.native_request:
                    command.append("--approve-index")
        return subprocess.run(command, check=False).returncode
    if args.native_request or args.inspect_native_request or args.personal_project or args.action == "update":
        raise ValueError("Repository request authorization and adoption maintenance require Managed Codex.")
    if not installed:
        raise ValueError("Install HAES for a runtime before initializing a repository.")
    script = installed_script(scope, installed["runtimeRoot"], "haes-bootstrap.mjs")
    command = [node, script, "apply" if apply else "plan", "--root", str(root)]
    if apply:
        if not args.selection or not args.yes:
            raise ValueError("Review the knowledge plan, then supply --selection and --yes.")
        command += ["--selection", str(caller_path(args.selection)), "--owner-confirmed", "--approved-scope", "docs/INDEX.md"]
    return subprocess.run(command, check=False).returncode


def local_tool(args, scope, installed):
    if args.command == "init":
        return initialize(args, scope, installed)
    if not installed:
        raise ValueError("Install HAES before using standalone local tools.")
    node = shutil.which("node")
    if not node:
        raise ValueError("Node.js is required for HAES local tools.")
    root = caller_path(args.root)
    runtime = installed["runtimeRoot"]
    if args.command == "graph":
        script = installed_script(scope, runtime, "knowledge-graph.mjs")
        command = [node, script, args.action or "validate", *args.values, "--root", str(root)]
    else:
        if not (args.worktree and args.remote and args.ref):
            raise ValueError("Supply --worktree, --remote and --ref for the cleanup plan.")
        apply = args.action == "apply" and not args.dry_run
        if apply and installed.get("mode", "managed") == "managed":
            raise ValueError("Use the Managed task-router cleanup protocol for this installation.")
        if apply and not (args.yes and args.inactive and args.plan_fingerprint):
            raise ValueError("Review the plan before applying. Supply its fingerprint, --inactive and --yes.")
        script = installed_script(scope, runtime, "haes-native-worktree.mjs")
        command = [node, script, "apply" if apply else "plan", "--root", str(root),
                   "--worktree", str(caller_path(args.worktree)), "--remote", args.remote, "--ref", args.ref]
        if apply:
            command += ["--plan-fingerprint", args.plan_fingerprint, "--inactive"]
    return subprocess.run(command, check=False).returncode


def confirm(args, changes, state):
    paths = sorted(str(path) for path, (before, after) in changes.items() if before != after)
    plan = {"command": args.command, "version": install.VERSION, "runtimes": state["runtimes"] if state else [],
            "mode": state.get("mode", "managed") if state else None,
            "routerAccess": state.get("routerAccess") if state else None,
            "runtimeRoot": state.get("runtimeRoot") if state else None,
            "codexMode": state.get("codexMode") if state else None, "changes": paths,
            "dryRun": args.dry_run}
    if args.json:
        emit(plan, True)
    else:
        selected = ", ".join(plan["runtimes"]) or "current installation"
        print(f"HAES {install.VERSION}  |  {args.command}  |  {selected}")
        if plan["mode"]:
            print("Execution mode: " + plan["mode"])
        if plan["routerAccess"]:
            print("Router access: " + ", ".join(f"{name} {access}" for name, access in plan["routerAccess"].items()))
        if plan["runtimeRoot"]:
            print("Runtime cache: " + plan["runtimeRoot"])
        print(f"{len(paths)} file changes")
        for path in paths:
            print(f"  {path}")
    if args.dry_run or not paths:
        return False
    if args.yes:
        return True
    if not sys.stdin.isatty() or args.json:
        raise ValueError("Use --yes to apply the plan in non-interactive mode.")
    return choose("Apply this plan", ("yes", "no"), "no") == "yes"


def run(args):
    interactive = args.command == "setup" and sys.stdin.isatty() and not (args.yes or args.json or args.dry_run)
    scope_name = args.scope or ("repository" if args.root and args.command not in LOCAL_TOOLS else None)
    if interactive and scope_name is None:
        scope_name = choose("Installation scope", ("global", "repository"), "global")
    scope = Scope(caller_path(home(args.haes_home, "HAES_HOME", Path.home() / ".haes")),
                  caller_path(home(args.codex_home, "CODEX_HOME", Path.home() / ".codex")),
                  caller_path(home(args.claude_home, "HAES_CLAUDE_HOME", Path.home())),
                  caller_path(args.root) if scope_name == "repository" else None)
    installed = scope.state_record()
    if args.command in LOCAL_TOOLS:
        if not installed and args.scope is None and scope.read(scope.registration) is None:
            try:
                project = Scope(scope.home, scope.codex_home, scope.claude_home, caller_path(args.root))
            except subprocess.CalledProcessError:
                pass
            else:
                project_install = project.state_record()
                if project_install:
                    scope, installed = project, project_install
        return local_tool(args, scope, installed)
    if args.command in ("status", "doctor"):
        if args.recover:
            if args.command != "doctor" or not args.yes or args.dry_run:
                raise ValueError("Use doctor --recover --yes to recover a transaction.")
            with tx.lock(scope.home, scope.roots):
                tx.recover(scope.journal, scope.roots)
            installed = scope.state_record()
        report = inspect(scope, installed)
        if not installed and (legacy := scope.legacy()):
            report.update(legacyCodexVersion=legacy["version"], mode="managed")
        if args.command == "doctor":
            report["capabilities"] = discovery(scope, args.discover)
            report["package"] = install.read_manifest()["version"]
        emit(report, args.json)
        return int(bool(report["conflicts"]) or report["pendingTransaction"])
    stored_config = scope.read(scope.config)
    action = args.action or "show"
    interactive_discovery = interactive and not args.dry_run
    if args.command == "agents":
        config = validate(load_json(stored_config)) if stored_config else preset()
        info = discovery(scope, args.discover)
        visible = ["codex"] if args.codex else ["claude"] if args.claude else list(RUNTIMES)
        emit({runtime: {"roles": config["bindings"][runtime], "capabilities": info[runtime]} for runtime in visible}, args.json)
        return 0
    if args.command == "config" and action in ("show", "export") and not (args.profile or args.set or args.mode):
        config = validate(load_json(stored_config)) if stored_config else preset()
        emit(config if action == "export" or not (args.codex or args.claude) else config["bindings"]["codex" if args.codex else "claude"],
             args.json)
        return 0
    if tx.pending(scope.journal, scope.roots):
        raise ValueError("An installation transaction is pending. Run doctor --recover --yes for this scope.")
    if args.command in ("rollback", "uninstall"):
        changes = scope.remove_plan(args.command == "rollback")
        if confirm(args, changes, installed):
            with tx.lock(scope.home, scope.roots):
                tx.commit(scope.journal, changes, scope.roots)
        return 0
    info = discovery(scope, args.discover or interactive_discovery)
    legacy = scope.legacy() if args.command in ("setup", "update") and args.runtime != "claude" else None
    runtime = args.runtime
    detected = [name for name, item in info.items() if item["installed"]]
    preferred = ("both" if len(detected) == 2 else detected[0] if detected else
                 "codex" if legacy else None)
    if interactive and not runtime:
        runtime = choose("Runtimes", (*RUNTIMES, "both"), preferred or "codex")
    if runtime:
        selected = list(RUNTIMES) if runtime == "both" else [runtime]
    else:
        selected = list(installed["runtimes"]) if installed else [preferred] if preferred and preferred != "both" else detected
    if installed:
        selected = [name for name in RUNTIMES if name in {*selected, *installed["runtimes"]}]
    if "codex" not in selected:
        legacy = None
    if args.command == "update" and not (installed or legacy):
        raise ValueError("No HAES installation is registered for this scope. Run setup.")
    if args.command == "update":
        current = tuple(map(int, (installed or legacy)["version"].split(".")))
        if current > tuple(map(int, install.VERSION.split("."))):
            raise ValueError("The installed release is newer. Use its rollback command to restore a prior release.")
    if args.command == "config":
        selected = installed["runtimes"] if installed else []
        if args.mode and not installed:
            raise ValueError("Use setup to choose a mode for a new installation or update to change a legacy installation.")
    if args.command in ("setup", "update") and not selected:
        raise ValueError("No coding runtime detected. Specify --runtime for offline setup.")
    if args.command == "setup" and installed and installed["version"] != install.VERSION:
        raise ValueError("Use update for an explicit installed version change.")
    if args.command == "config" and installed and installed["version"] != install.VERSION:
        raise ValueError("Use the installed package version to reconfigure or run update first.")
    if args.command == "config" and (args.codex or args.claude):
        expected = "codex" if args.codex else "claude"
        if action == "import" or args.profile or any(not override.startswith(expected + ".") for override in args.set):
            raise ValueError("Runtime filters apply to display and role-specific --set overrides.")
    default_mode = installed.get("mode", "managed") if installed else "managed" if legacy else "native"
    mode = args.mode or default_mode
    if interactive and not args.mode:
        mode = choose("Execution mode", EXECUTION_MODES, default_mode)
    if legacy and installed and default_mode != "managed" and not (args.mode or interactive):
        raise ValueError("Choose --mode explicitly to combine the legacy Managed install with the current Native scope.")
    config = validate(load_json(stored_config)) if stored_config else preset()
    profile = args.profile
    if interactive and not (profile or stored_config or legacy):
        profile = choose("Profile", PRESETS, "balanced")
    if profile:
        config = preset(profile)
    if args.command == "config" and action == "import":
        source = caller_path(args.file)
        if source.stat().st_size > 128_000:
            raise ValueError("Configuration import exceeds 128 KB.")
        config = validate(load_json(source.read_bytes()))
    defaults = preset(config["profile"])["bindings"]["codex"]
    if legacy and "codex" in selected and not args.profile and config["bindings"]["codex"] == defaults:
        codex.migrate_preferences(scope.codex_home, config, legacy, scope.read)
    config = apply_overrides(config, args.set)
    if interactive:
        config = wizard({name: info[name] for name in selected}, config)
    models = info["codex"]["models"]
    if not models and installed and "codex" in installed["runtimes"]:
        previous_catalog = scope.read(scope.state / "codex-model-discovery.json")
        if previous_catalog:
            models = load_json(previous_catalog)
    validate_models("codex", config["bindings"]["codex"], models)
    if args.command == "config" and not selected:
        changes = {scope.config: (stored_config, json_bytes(config))}
        if confirm(args, changes, None):
            with tx.lock(scope.home, scope.roots):
                tx.commit(scope.journal, changes, scope.roots)
        return 0
    package = install.read_manifest()
    preview, state = scope.install_plan(config, selected, models, package, mode=mode, legacy=legacy)
    if not confirm(args, preview, state):
        return 0
    with tx.lock(scope.home, scope.roots):
        for path, (before, _) in preview.items():
            if scope.read(path) != before:
                raise ValueError(f"Changed since plan review: {path}")
        changes, _ = scope.install_plan(config, selected, models, package, mode=mode, stage=True, legacy=legacy)
        if changes != preview:
            raise ValueError("The installation plan changed after review. Run setup again.")
        tx.commit(scope.journal, changes, scope.roots)
    if not args.json:
        print("HAES configuration applied. Restart the selected runtime to load it.")
    return 0


def main():
    try:
        if sys.argv[1:] == ["--check-package"]:
            install.read_manifest()
            return 0
        return run(arguments())
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError, EOFError) as error:
        print(f"haes: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("HAES cancelled. Use doctor if a transaction was interrupted.", file=sys.stderr)
        return 130


if __name__ == "__main__":
    sys.exit(main())
