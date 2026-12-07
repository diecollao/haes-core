# Developing and testing HAES Core

Start at [the knowledge index](INDEX.md). TypeScript router files, generic Codex payload and release builder are authoritative. Keep compilations, dependencies, generated manifests and archives out of Git.

```text
cd router
npm ci --ignore-scripts
npm test
cd ..
node --test tests/hooks.test.mjs
python -B build_package.py
python -B -m unittest discover -s tests -p test_release_scan.py -v
python -B tools/test_package.py
```

Use a disposable Codex home and Git fixture. Where the native Codex executable is installed, the adoption probe tests the App Server loader and MCP using an empty home. Hosted CI uses the offline suite and the real local MCP transport. It leaves authenticated model probes to authorized local runs. The platform matrix covers Windows, Linux and macOS. Worktree cleanup retains ambiguous cases when the required platform activity probe is unavailable.

The router tests include the repository CLI lifecycle, synthetic release upgrades, and local native approval evidence. To exercise ordinary requests with authenticated native Codex, prepare an isolated installed `CODEX_HOME` and run `node tests/native-repository-adoption.mjs --run --case=init`. Run each additional case in its own synthetic fixture. The probe never copies credentials or writes global settings.

Before publishing, inspect the staged set and run both an inventory scan and a secret scanner locally. Use Gitleaks with redacted output. Commit only intended source. Scan the committed tree, server-visible history and the final ZIP. Follow the [release procedure](RELEASES.md) for other server-visible surfaces.

```text
python -B tools/scan_release.py --staged
gitleaks git --staged --redact=100 --no-banner .
python -B tools/scan_release.py --ref HEAD
python -B tools/scan_release.py --archive dist/HAES-Core-<version>.zip --gitleaks PATH_TO_GITLEAKS
```

The artifact inventory recomputes package and nested runtime digests before the scoped Gitleaks rule treats generated manifest SHA-256 values as hashes.

Replace `<version>` with the value in `VERSION`. For contribution scope and security reporting, see [Contributing](../CONTRIBUTING.md) and the [security policy](../SECURITY.md).
