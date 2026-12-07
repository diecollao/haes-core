"""Check the exact staged tree, commit, or release archive for private machine data."""
from __future__ import annotations

import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
from zipfile import ZipFile


PRIVATE_FILES = {"auth.json", "credentials.json", "state.json", "supermemory.json",
                 "id_rsa", "id_ed25519", "id_ecdsa", "known_hosts"}
PRIVATE_DIRECTORIES = {".git", ".codex", "sessions", "archived_sessions", "memories", "backups",
                       "data-haes", "logs", "evidence"}
MACHINE_PATH = re.compile(
    rb"(?i)(?:[A-Z]:[/\\]+Users[/\\]+|/home/|/Users/)"
    rb"(?!(?:fixture|example|developer|user|[a-z0-9_-]+-(?:fixture|example))[/\\])"
    rb"[a-z0-9_. -]{1,64}[/\\]"
)
PRIVATE_KEY = re.compile(rb"-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----")
MAX_MEMBER_BYTES = 32 * 1024 * 1024
PKCE_BROWSER_FILES = ("node_modules/pkce-challenge/dist/index.browser.d.ts",
                      "node_modules/pkce-challenge/dist/index.browser.js")


def scan(data: bytes, denied: list[bytes], *, words: tuple[re.Pattern[bytes], ...] = (),
         nested: bool = False) -> tuple[int, list[tuple[str, str]]]:
    violations = []
    count = 0
    with ZipFile(BytesIO(data)) as bundle:
        names = set()
        for member in bundle.infolist():
            raw = member.filename
            path = PurePosixPath(raw)
            if path.is_absolute() or ".." in path.parts or ":" in raw or "\\" in raw:
                violations.append((raw, "unsafe path"))
                continue
            if member.is_dir():
                continue
            name = path.as_posix()
            if name in names or stat.S_ISLNK(member.external_attr >> 16):
                violations.append((name, "duplicate or symbolic link"))
                continue
            names.add(name)
            if member.file_size > MAX_MEMBER_BYTES:
                violations.append((name, "entry exceeds audit size limit"))
                continue
            count += 1
            content = bundle.read(member)
            parts = {part.casefold() for part in path.parts}
            vendored = nested and "node_modules" in parts
            if not vendored:
                if (path.name.casefold() in PRIVATE_FILES or parts & PRIVATE_DIRECTORIES
                        or path.name.startswith(".env")
                        or path.suffix.casefold() in {".key", ".p12", ".pfx", ".sqlite", ".sqlite3", ".jsonl", ".log"}):
                    violations.append((name, "local account, state or execution data"))
                if name != "tools/scan_release.py" and PRIVATE_KEY.search(content):
                    violations.append((name, "private key marker"))
                if MACHINE_PATH.search(content):
                    violations.append((name, "machine-specific home path"))
            lowered = content.lower()
            if any(marker in lowered for marker in denied) or any(word.search(lowered) for word in words):
                violations.append((name, "excluded local marker"))
            if path.suffix.casefold() == ".zip":
                if nested or name != "payload/router-runtime.zip":
                    violations.append((name, "unexpected nested archive"))
                    continue
                nested_count, nested_violations = scan(content, denied, words=words, nested=True)
                count += nested_count
                violations.extend((f"{name}/{child}", reason) for child, reason in nested_violations)
    return count, violations


def verify_manifest(data: bytes) -> None:
    with ZipFile(BytesIO(data)) as bundle:
        manifest = json.loads(bundle.read("manifest.json"))
        files = {member.filename for member in bundle.infolist() if not member.is_dir()} - {"manifest.json"}
        hashes = manifest["files"]
        if manifest["schema"] != "haes-core-package.v1" or files != set(hashes):
            raise ValueError("Release inventory does not match its manifest.")
        for name, expected in hashes.items():
            if sha256(bundle.read(name)).hexdigest() != expected:
                raise ValueError(f"Release hash mismatch: {name}")
        with ZipFile(BytesIO(bundle.read("payload/router-runtime.zip"))) as runtime:
            hashes = manifest["runtimeHashes"]
            if set(runtime.namelist()) != set(hashes) or sorted(hashes) != manifest["runtimeFiles"]:
                raise ValueError("Runtime inventory does not match its manifest.")
            for name, expected in hashes.items():
                if sha256(runtime.read(name)).hexdigest() != expected:
                    raise ValueError(f"Runtime hash mismatch: {name}")


def scan_secrets(executable: Path, path: Path, data: bytes) -> None:
    config = Path(__file__).with_name("gitleaks-artifact.toml")
    subprocess.run([str(executable), "dir", "--no-banner", "--redact=100", "--max-archive-depth", "2",
                    "--max-target-megabytes", "32", "--config", str(config), str(path)], check=True)
    # Gitleaks archive sniffing can misclassify these vendored JavaScript files.
    with ZipFile(BytesIO(data)) as bundle, ZipFile(BytesIO(bundle.read("payload/router-runtime.zip"))) as runtime:
        for name in set(runtime.namelist()).intersection(PKCE_BROWSER_FILES):
            content = runtime.read(name)
            content.decode("utf-8")
            subprocess.run([str(executable), "stdin", "--no-banner", "--redact=100"], input=content, check=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--staged", action="store_true")
    source.add_argument("--ref")
    source.add_argument("--archive", type=Path)
    parser.add_argument("--deny-text", action="append", default=[])
    parser.add_argument("--deny-word", action="append", default=[])
    parser.add_argument("--gitleaks", type=Path)
    args = parser.parse_args()
    if args.gitleaks and not args.archive:
        parser.error("--gitleaks supplements scans of a release archive")
    if args.archive:
        data = args.archive.read_bytes()
    else:
        ref = subprocess.check_output(["git", "write-tree"], text=True).strip() if args.staged else args.ref
        object_id = subprocess.check_output(["git", "rev-parse", "--verify", "--end-of-options", ref], text=True).strip()
        data = subprocess.check_output(["git", "archive", "--format=zip", object_id])
    words = tuple(re.compile(rb"(?<![a-z0-9])" + re.escape(item.lower().encode("utf-8")) + rb"(?![a-z0-9])")
                  for item in args.deny_word if item)
    count, violations = scan(data, [item.lower().encode("utf-8") for item in args.deny_text if item], words=words)
    for name, reason in violations:
        print(f"{reason}: {name}")
    if not violations and args.archive:
        verify_manifest(data)
        if args.gitleaks:
            scan_secrets(args.gitleaks, args.archive, data)
    print(f"Privacy inventory scanned {count} files with {len(violations)} finding(s).")
    return int(bool(violations))


if __name__ == "__main__":
    raise SystemExit(main())
