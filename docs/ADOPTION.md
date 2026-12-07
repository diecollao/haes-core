# HAES Core adoption

## Global Codex installation

The installer adds HAES instructions and native role definitions to the selected Codex home. New and existing projects then receive the global routing policy without repository edits. Project instructions remain applicable and take precedence for project-specific conventions. Installation does not scan or rewrite projects.

For an existing repository without HAES, open it normally. The primary reads the applicable local instructions and existing knowledge index (or equivalent) before engineering work. HAES does not inject `AGENTS.md`, hooks, skills or other shared configuration into that repository. Documentation changes are limited to the approved task scope and existing sources of truth.

## Knowledge bootstrap for a new owned repository

After a material task's scope is approved, the Engineering Lead may inventory a genuinely new repository:

Resolve the installed router directory from `CODEX_HOME/haes-core/installation.json` (`runtimeRoot`), then run:

```text
node RUNTIME_ROOT/scripts/haes-bootstrap.mjs plan --root PROJECT
```

The release installer also resolves the same registered runtime on your behalf.

```text
python install.py bootstrap --codex-home CODEX_HOME --root PROJECT --mode plan
```

`plan` is bounded and read-only. It lists existing documentation and code evidence, duplicate candidates, the index state, and an inventory fingerprint. It does not infer architecture or establish ownership. Review actual sources and select only documents that form a useful durable map. If there are no authoritative documents, do not create an empty index.

To apply a reviewed selection, the task must already authorize this exact repository and `docs/INDEX.md` write, and the repository owner must be confirmed. The selection JSON schema is `haes.knowledge-bootstrap.selection.v1`; it must set `reviewed: true`, contain the current `planFingerprint`, and name at least one existing Markdown source with a short review reason. Then run:

```text
node RUNTIME_ROOT/scripts/haes-bootstrap.mjs apply --root PROJECT --selection reviewed-selection.json --owner-confirmed --approved-scope docs/INDEX.md
```

The command refuses implicit scope, stale inventory, unsafe symlinks, and replacement of an existing index. Repeating an identical apply is idempotent. The user-facing approval for a material task is the authorization boundary; the flags are explicit evidence passed to the local tool, not a substitute for that approval.

## Global use without shared configuration

HAES is available through the effective global Codex home in new repositories and existing projects that have not adopted it. Follow local ownership, instructions and conventions. Do not copy HAES payload files into third-party or existing repositories unless their owner explicitly authorizes that repository-level adoption. A repository can adopt HAES Core separately by installing it from its canonical package and reviewing its installation diff.
