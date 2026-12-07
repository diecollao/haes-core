"""Build an explicit, path-safe manifest for HAES Core source and runtime."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import zipfile


ROOT = Path(__file__).resolve().parent
SOURCE_DIRS = ("docs", "payload/codex", "payload/shared", "router", "tests", "haes_cli",
               "bin", "plugins", ".agents/plugins", ".claude-plugin")
ROOT_FILES = ("README.md", "LICENSE", "CONTRIBUTING.md", "SECURITY.md", "VERSION",
              "install.py", "build_manifest.py", "build_package.py", "package.json",
              "manifest.json", "payload/router-runtime.zip")
EXCLUDED_DIRS = {".git", "node_modules", "dist", "__pycache__", "runtime-additions"}
EXCLUDED_SUFFIXES = {".pyc", ".tsbuildinfo"}
NATIVE_RUNTIME_FILES = (
    "LICENSE", "package.json", "dist/worktree-git.js", "scripts/haes-bootstrap.mjs",
    "scripts/knowledge-bootstrap.mjs", "scripts/knowledge-graph.mjs", "scripts/haes-native-worktree.mjs",
)


def files_under(base: Path):
    if not base.is_dir():
        return
    for path in sorted(base.rglob("*")):
        if not path.is_file() or path.is_symlink():
            continue
        relative_parts = path.relative_to(ROOT).parts
        if EXCLUDED_DIRS.intersection(relative_parts) or path.suffix in EXCLUDED_SUFFIXES:
            continue
        if path.name == "manifest.json":
            continue
        yield path


def package_files(include_manifest: bool = False):
    selected = [ROOT / relative for relative in ROOT_FILES
                if (ROOT / relative).is_file() and (relative != "manifest.json" or include_manifest)]
    for directory in SOURCE_DIRS:
        selected.extend(files_under(ROOT / directory) or [])
    return sorted(set(selected))


def source_tree_hash() -> str:
    digest = hashlib.sha256()
    for path in files_under(ROOT / "router") or []:
        relative = path.relative_to(ROOT / "router").as_posix().encode("utf-8")
        data = path.read_bytes()
        digest.update(len(relative).to_bytes(4, "big")); digest.update(relative)
        digest.update(len(data).to_bytes(8, "big")); digest.update(data)
    return digest.hexdigest()


def build(source_commit: str | None = None) -> dict:
    if source_commit is not None and not re.fullmatch(r"[0-9a-f]{40}", source_commit):
        raise ValueError("sourceCommit must be a full lowercase 40-character SHA-1")
    files = {path.relative_to(ROOT).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
             for path in package_files()}
    runtime_archive = ROOT / "payload/router-runtime.zip"
    if not runtime_archive.is_file():
        raise ValueError("Runtime archive is missing; build from canonical router source first.")
    with zipfile.ZipFile(runtime_archive) as archive:
        runtime = sorted(archive.namelist())
        if len(runtime) != len(set(runtime)):
            raise ValueError("Runtime archive contains duplicate paths.")
        runtime_hashes = {name: hashlib.sha256(archive.read(name)).hexdigest() for name in runtime}
    if not set(NATIVE_RUNTIME_FILES).issubset(runtime_hashes):
        raise ValueError("The release is missing standalone Native tooling.")
    codex = sorted(path.relative_to(ROOT / "payload/codex").as_posix()
                   for path in files_under(ROOT / "payload/codex") or [])
    return {"schema": "haes-core-package.v1", "version": (ROOT / "VERSION").read_text(encoding="utf-8").strip(),
            "minimums": {"node": "22.13.0", "python": "3.11"},
            "sourceCommit": source_commit, "sourceTreeDigest": source_tree_hash(),
            "runtimeFiles": runtime, "runtimeHashes": runtime_hashes,
            "nativeRuntimeHashes": {name: runtime_hashes[name] for name in NATIVE_RUNTIME_FILES},
            "codexFiles": codex, "files": files}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-commit")
    args = parser.parse_args()
    data = json.dumps(build(source_commit=args.source_commit), indent=2, sort_keys=True) + "\n"
    (ROOT / "manifest.json").write_text(data, encoding="utf-8", newline="\n")
