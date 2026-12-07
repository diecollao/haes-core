# HAES Core knowledge index

| Topic | Source of truth | Implementation and checks |
|---|---|---|
| Global workflow, authorization and repository adoption | [Specification](SPECIFICATION.md), [adoption](ADOPTION.md), [adoption decision](decisions/repository-adoption.md), [autonomy decision](decisions/autonomy-by-default.md) | `payload/codex/AGENTS.md`, `payload/codex/skills/decision-driven-engineering/SKILL.md`, `router/src/natural-authorization.ts`, `router/src/native-messages.ts`, `router/scripts/haes-repository.mjs`, `router/src/adoption-baseline.ts`, `router/test/haes-repository.test.mjs` |
| Contracts, review, DAG and state | [Architecture](ARCHITECTURE.md), [autonomy decision](decisions/autonomy-by-default.md) | `router/src/engine.ts`, `router/src/schema.ts`, `router/src/dag.ts`, `router/test/haes.test.mjs` |
| Install, migrate, update and rollback | [Installation](INSTALL.md), [upgrade](UPGRADE.md), [compatibility](COMPATIBILITY.md) | `install.py`, `build_package.py`, `tests/test_installation.py`, `tests/native-global-adoption.mjs` |
| Hooks, memory and local policies | [Hook policy](HOOKS.md) | `payload/codex/supermemory/remote-memory-guard.cjs`, `tests/hooks.test.mjs` |
| Managed worktrees and knowledge | [Specification](SPECIFICATION.md) | `router/src/worktree-lifecycle.ts`, `router/scripts/knowledge-graph.mjs`, `router/test/worktree-lifecycle.test.mjs` |
| Evaluation, testing and releases | [Development and CI](CONTRIBUTING.md), [evaluation protocol](../router/docs/evaluation.md), [releases](RELEASES.md) | `.github/workflows/ci.yml`, `router/scripts/eval/pilot.mjs`, `tools/scan_release.py`, `build_manifest.py` |
| Public entry points | [Project overview](../README.md), [contributing](../CONTRIBUTING.md), [security policy](../SECURITY.md), [MIT license](../LICENSE) | `build_package.py`, `tests/test_installation.py` |
