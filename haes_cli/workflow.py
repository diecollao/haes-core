"""Load the canonical cooperative HAES methodology for runtime adapters."""

from pathlib import Path


_SHARED = Path(__file__).resolve().parents[1] / "payload" / "shared"
_VALID_MODES = {"native", "managed"}
_VALID_ROUTER_ACCESS = {"none", "full", "read-only"}


def _mode_note(mode: str, router_access: str) -> str:
    if mode == "native":
        return (
            "Native execution uses the runtime's built-in delegation and local tools where available. Keep planning "
            "and recovery lightweight in context or ordinary artifacts; do not add a scheduler or ledger. Agent "
            "coordination and review remain cooperative and cannot provide deterministic lifecycle guarantees."
        )
    if router_access == "full":
        return (
            "- Create or submit the versioned contract and register the native evaluator. Use "
            "`inspect_scope_authorization` and `authorize_scope` to bind the actual user request to that version. "
            "Treat missing evidence as a blocker for Managed authorization.\n"
            "- Use `recommend_execution` before dispatch. For every native spawn, reserve capacity, record "
            "the spawn attempt, and wait for `spawnAllowed` before calling the native agent tool. Bind the "
            "observed native reference and register execution. Submit independent owned work units through "
            "`submit_plan` and update their status from actual progress.\n"
            "- Use `inspect_candidate`, `record_delivery`, and `record_review` to bind checks and the documentation "
            "gate to the exact candidate. Keep in-scope corrections with the same Lead and independently "
            "inspect the changed candidate.\n"
            "- Reconcile interruptions from observed native and workspace evidence before retrying. Hold "
            "ambiguous reservations and worktrees. For Managed cleanup use `worktree_allocate`, `worktree_seal` "
            "and `worktree_cleanup` with the configured remote, ref, and verified publication after an "
            "authorized push.\n\n"
            "These controls apply to state the router observes. Native execution and permissions remain "
            "under the runtime's control."
        )
    if router_access == "read-only":
        return (
            "Managed mode has read-only task-router access in this runtime. Use it only for supported inspection; "
            "do not claim that transitions, reservations, evidence writes or recovery were enforced. Continue only "
            "where the missing control does not invalidate a required safety or acceptance condition."
        )
    return (
        "Managed mode was selected but task-router is unavailable. Do not claim Managed guarantees or emulate its "
        "contracts locally. Stop before any task step whose acceptance depends on router enforcement, and report "
        "the missing integration."
    )


def workflow(mode: str, runtime: str, router_access: str) -> str:
    """Return the common execution policy with truthful runtime/mode limits."""
    if mode not in _VALID_MODES:
        raise ValueError(f"Unsupported HAES mode: {mode}")
    if router_access not in _VALID_ROUTER_ACCESS:
        raise ValueError(f"Unsupported router access: {router_access}")
    if mode == "native" and router_access != "none":
        raise ValueError("Native mode cannot depend on task-router access")
    shared = (_SHARED / "workflow.md").read_text(encoding="utf-8").strip()
    hint = f"Runtime: {runtime}. Execution mode: {mode}."
    if mode == "native":
        extension = (
            "Native mode uses only the runtime's available agents, tools, shared instructions and local files. "
            "Keep a concise task plan and handoff notes in the active work context or ordinary local artifacts. "
            "Do not create a parallel scheduler, reservation ledger or router-shaped state store. "
            "Parallelism, role adherence, recovery and review separation are cooperative behaviors; they are "
            "not deterministic guarantees."
        )
    elif router_access == "full":
        extension = (
            "Managed mode may use the installed task-router for versioned persistent contracts, supported "
            "deterministic transitions, policy checks within its protocol, execution reservations, structured "
            "evidence, recovery/reconciliation and telemetry. Follow the installed Managed workflow skill for "
            "exact operations. The router does not control provider execution, prove capabilities it cannot "
            "observe, or grant platform permissions."
        )
    else:
        extension = _mode_note(mode, router_access)
    return f"{hint}\n\n{shared}\n\n## Execution-control mode\n\n{extension}"


def files(runtime: str, mode: str, router_access: str) -> dict[str, bytes]:
    """Render shared instruction and skill assets for an adapter."""
    body = workflow(mode, runtime, router_access)
    results: dict[str, bytes] = {}
    for source_name, target in (
        ("AGENTS.md", "AGENTS.md"),
        ("AGENT_ROUTING.md", "AGENT_ROUTING.md"),
        ("decision-driven-engineering.md", "skills/decision-driven-engineering/SKILL.md"),
    ):
        template = (_SHARED / source_name).read_text(encoding="utf-8")
        rendered = template.replace("{{WORKFLOW}}", body).replace(
            "{{MODE_NOTE}}", _mode_note(mode, router_access)
        )
        results[target] = (rendered.rstrip() + "\n").encode("utf-8")
    return results
