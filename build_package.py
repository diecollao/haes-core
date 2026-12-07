"""Build the self-contained runtime and deterministic HAES Core release ZIP."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import zipfile

import build_manifest


ROOT = Path(__file__).resolve().parent
DIST = ROOT / "dist"
ROUTER = ROOT / "router"
RUNTIME = ROOT / "payload" / "router-runtime.zip"
VERSION = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
ARCHIVE = DIST / f"HAES-Core-{VERSION}.zip"
OMIT_DIRS = {".git", "node_modules", "dist", "__pycache__"}


def run_npm(arguments: list[str]) -> None:
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm") or shutil.which("npm")
    node = shutil.which("node")
    if not npm or not node:
        raise RuntimeError("Node.js and npm are required to build HAES Core.")
    npm_path = Path(npm).resolve()
    if os.name == "nt" and npm_path.suffix.lower() in {".cmd", ".bat"}:
        npm_cli = npm_path.parent / "node_modules" / "npm" / "bin" / "npm-cli.js"
        if not npm_cli.is_file():
            raise RuntimeError("Could not locate npm-cli.js beside the Windows npm shim.")
        command = [node, str(npm_cli), *arguments]
    else:
        command = [npm, *arguments]
    subprocess.run(command, cwd=ROUTER, check=True)


def prepare_router() -> None:
    router_package = json.loads((ROUTER / "package.json").read_text(encoding="utf-8"))
    if router_package["version"] != VERSION:
        raise RuntimeError("Router package and HAES Core release versions must match.")
    run_npm(["ci", "--ignore-scripts"])
    run_npm(["test"])
    subprocess.run(["python", "-B", "-m", "unittest", "discover", "-s", "test", "-p", "test*.py"],
                   cwd=ROUTER, check=True)
    trace_test = ROUTER / "test" / "evaluation-trace.test.py"
    if trace_test.is_file():
        subprocess.run(["python", "-B", str(trace_test)], cwd=ROUTER, check=True)
    run_npm(["prune", "--omit=dev", "--ignore-scripts"])


def archive_runtime() -> None:
    router_package = json.loads((ROUTER / "package.json").read_text(encoding="utf-8"))
    if router_package["version"] != VERSION:
        raise RuntimeError("Router package and HAES Core release versions must match.")
    if (ROUTER / "node_modules" / "typescript").exists():
        raise RuntimeError("Runtime archive must be prepared with production-only dependencies.")
    runtime = {"LICENSE": (ROOT / "LICENSE").read_bytes()}
    def add(path: Path, archive_name: str):
        if path.is_file() and not path.is_symlink():
            runtime[archive_name] = path.read_bytes()

    add(ROUTER / "package.json", "package.json")
    add(ROUTER / "config" / "runtime-catalog.json", "config/runtime-catalog.json")
    add(ROUTER / "docs" / "evaluation.md", "docs/evaluation.md")
    for relative in ("dist", "node_modules", "scripts", "test"):
        base = ROUTER / relative
        for path in sorted(base.rglob("*")):
            if not path.is_file() or path.is_symlink():
                continue
            parts = path.relative_to(ROUTER).parts
            if relative == "node_modules":
                if ".bin" in parts or parts[:3] == ("node_modules", "zod", "src"):
                    continue
            elif relative == "dist":
                if {".git", "node_modules", "__pycache__"}.intersection(parts):
                    continue
            elif OMIT_DIRS.intersection(parts):
                continue
            if relative == "dist" and path.suffix != ".js":
                continue
            if path.suffix in {".pyc", ".tsbuildinfo"}:
                continue
            add(path, path.relative_to(ROUTER).as_posix())
    required_runtime = {
        "dist/index.js",
        "node_modules/zod/index.js",
        "node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js",
    }
    if not required_runtime.issubset(runtime):
        raise RuntimeError("Built runtime is missing the MCP entry point or production dependencies.")
    if any(name.startswith("node_modules/zod/src/") for name in runtime):
        raise RuntimeError("Runtime archive includes unused Zod source/test fixtures.")

    temporary = RUNTIME.with_suffix(".zip.tmp")
    with zipfile.ZipFile(temporary, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
        for name, data in sorted(runtime.items()):
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            bundle.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    temporary.replace(RUNTIME)


def write_package(source_commit: str | None = None) -> str:
    if source_commit and not re.fullmatch(r"[0-9a-f]{40}", source_commit):
        raise ValueError("--source-commit must be a full lowercase 40-character SHA-1")
    (ROOT / "manifest.json").write_text(
        json.dumps(build_manifest.build(source_commit=source_commit), indent=2, sort_keys=True) + "\n",
        encoding="utf-8", newline="\n")
    DIST.mkdir(exist_ok=True)
    with zipfile.ZipFile(ARCHIVE, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
        for path in build_manifest.package_files(include_manifest=True):
            relative = path.relative_to(ROOT).as_posix()
            info = zipfile.ZipInfo(relative, (1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            bundle.writestr(info, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    digest = hashlib.sha256(ARCHIVE.read_bytes()).hexdigest()
    (DIST / "SHA256SUMS").write_text(f"{digest}  {ARCHIVE.name}\n", encoding="ascii", newline="\n")
    print(f"{ARCHIVE}\nSHA-256 {digest}")
    return digest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-commit", help="Full 40-character SHA from the exact source archive.")
    parser.add_argument("--package-only", action="store_true",
                        help="Package prebuilt `router/dist` and production-only `router/node_modules`; do not test or rebuild.")
    args = parser.parse_args()
    if args.source_commit and not re.fullmatch(r"[0-9a-f]{40}", args.source_commit):
        parser.error("--source-commit must be a full lowercase 40-character SHA-1")
    if not args.package_only:
        prepare_router()
    archive_runtime()
    write_package(source_commit=args.source_commit)


if __name__ == "__main__":
    main()
