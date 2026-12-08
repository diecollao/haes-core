# HAES Core engineering

Start with [docs/INDEX.md](docs/INDEX.md). Keep the common methodology in `payload/shared`, legacy Codex installer assets in `payload/codex`, and the optional Managed control protocol in `router`. Keep Native tooling independent of the MCP server and its dependencies. Change source and tests in the same delivery.

Use `npm test` in `router` and `python -B build_package.py` in the repository root. Run `python -B -m unittest discover -s tests -p 'test_*.py' -v` after building the release. Use disposable Codex homes and synthetic Git fixtures for testing.

Keep account settings, local policy overlays, task state, credentials, conversations, and execution evidence outside Git. Verify the exact candidate and destination before any separately authorized release or push.

## HAES repository workflow

- Use focused, read-only Luna exploration for independent repository questions. Give each explorer the Git root, branch or commit, scope, relevant instructions and knowledge entry points. Ask for findings with file or symbol references, executed checks and open questions. Verify release-critical claims against source, tests or CI.
- Use the installed HAES plan and native evidence for explicit repository initialization or maintenance. Preserve existing knowledge maps and project instructions. Use disjoint ownership for implementation and inspect the final diff and test results from the same candidate.
- For an authorized release, resolve the existing production workflow, repository, destination and exact commit. Preserve unrelated working-tree changes. Track the workflow for that commit through completion and verify the production target where the project documents a smoke check. Record the commit, run URL, result and any blocked verification.
