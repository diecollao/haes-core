# HAES Core knowledge index

| Topic | Source of truth | Implementation and checks |
|---|---|---|
| Global workflow and repository adoption | [Specification](SPECIFICATION.md), [adoption](ADOPTION.md) | `payload/codex/AGENTS.md`, `payload/codex/skills/decision-driven-engineering/SKILL.md`, `router/scripts/haes-bootstrap.mjs` |
| Contracts, review, DAG and state | [Architecture](ARCHITECTURE.md) | `router/src/engine.ts`, `router/src/schema.ts`, `router/src/dag.ts`, `router/test/haes.test.mjs` |
| Install, migrate, update and rollback | [Installation](INSTALL.md), [upgrade](UPGRADE.md), [compatibility](COMPATIBILITY.md) | `install.py`, `build_package.py`, `tests/test_installation.py` |
| Hooks, memory and local policies | [Hook policy](HOOKS.md) | `payload/codex/supermemory/remote-memory-guard.cjs`, `tests/hooks.test.mjs` |
| Managed worktrees and knowledge | [Specification](SPECIFICATION.md) | `router/src/worktree-lifecycle.ts`, `router/scripts/knowledge-graph.mjs`, `router/test/worktree-lifecycle.test.mjs` |
| Evaluation, testing and releases | [Contributing](CONTRIBUTING.md), [releases](RELEASES.md) | `.github/workflows/ci.yml`, `router/scripts/eval/pilot.mjs`, `tools/scan_release.py` |
