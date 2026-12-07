# HAES Core engineering

Start with [docs/INDEX.md](docs/INDEX.md). Keep portable workflow defaults in `payload/codex` and router behavior in `router`. The installed bundle is built from this repository. Change source and tests in the same delivery.

Use `npm test` in `router` and `python -B build_package.py` in the repository root. Run `python -B -m unittest discover -s tests -p 'test_*.py' -v` after building the release. Use disposable Codex homes and synthetic Git fixtures for testing.

Keep account settings, local policy overlays, task state, credentials, conversations, and execution evidence outside Git. Verify the exact candidate and destination before any separately authorized release or push.
