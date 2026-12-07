#!/usr/bin/env python3
"""Read-only Codex/Git worktree inventory. Emits JSON; never mutates Git state."""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import subprocess
import sys
import time
import tomllib
from collections import defaultdict
from pathlib import Path

SKIP_DIRS = {".git", "node_modules", "vendor", "target", "dist", ".next", ".venv", "venv", "__pycache__", ".cache", "AppData", "WindowsApps"}
ARTIFACT_DIRS = {"node_modules", "dist", "target", "build", "coverage", ".next", ".venv", ".cache", "output"}


def canon(p: str | Path) -> str:
    text = str(p)
    if os.name == "nt" and text.startswith("\\\\?\\"):
        text = text[4:]
    try:
        return os.path.normcase(os.path.realpath(os.path.expandvars(text)))
    except OSError:
        return os.path.normcase(os.path.abspath(text))


def run_git(path: str | Path, *args: str, timeout: int = 20) -> tuple[int, bytes, str]:
    try:
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith("GIT_")}
        env.update(GIT_OPTIONAL_LOCKS="0", GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0")
        p = subprocess.run(["git", "--no-replace-objects", "--no-optional-locks", "-C", str(path),
                            "-c", "core.fsmonitor=false", *args], env=env, stdout=subprocess.PIPE,
                           stderr=subprocess.PIPE, timeout=timeout, check=False)
        return p.returncode, p.stdout, p.stderr.decode("utf-8", "replace")[:400]
    except (OSError, subprocess.TimeoutExpired) as exc:
        return 127, b"", type(exc).__name__


def git_top(path: Path) -> str | None:
    rc, out, _ = run_git(path, "rev-parse", "--show-toplevel")
    if rc:
        return None
    try:
        return out.decode("utf-8", "strict").strip()
    except UnicodeError:
        return None


def read_config(home: Path) -> tuple[list[str], str | None]:
    f = home / "config.toml"
    if not f.is_file():
        return [], "config.toml missing"
    try:
        data = tomllib.loads(f.read_text(encoding="utf-8"))
        return list(data.get("projects", {}).keys()), None
    except Exception as exc:
        return [], f"config.toml parse error: {type(exc).__name__}"


def sqlite_roots(home: Path) -> tuple[list[dict], list[str]]:
    roots: list[dict] = []
    dbs: list[str] = []
    for f in sorted(home.glob("*.sqlite")):
        dbs.append(f.name)
        try:
            uri = f.as_uri() + "?mode=ro"
            con = sqlite3.connect(uri, uri=True, timeout=3)
            con.execute("PRAGMA query_only=ON")
            tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if "project_roots" in tables:
                for (p,) in con.execute("SELECT path FROM project_roots WHERE path IS NOT NULL"):
                    if isinstance(p, str) and p:
                        roots.append({"path": p, "source": "sqlite.project_roots"})
            if "threads" in tables:
                cols = {r[1] for r in con.execute("PRAGMA table_info(threads)")}
                if "cwd" in cols:
                    for (p,) in con.execute("SELECT DISTINCT cwd FROM threads WHERE cwd IS NOT NULL"):
                        if isinstance(p, str) and p:
                            roots.append({"path": p, "source": "sqlite.threads.cwd"})
            con.close()
        except Exception as exc:
            roots.append({"path": "", "source": f"sqlite.{f.name}", "error": type(exc).__name__})
    return roots, dbs


def add_path(paths: dict[str, dict], value: str, source: str) -> None:
    if not value:
        return
    key = canon(value)
    record = paths.setdefault(key, {"path": os.path.abspath(os.path.expandvars(value)), "sources": []})
    if source not in record["sources"]:
        record["sources"].append(source)


def discover_git(path: Path, nearby: bool, bounds: dict) -> tuple[dict[str, dict], list[dict]]:
    found: dict[str, dict] = {}
    skipped = []
    if not path.exists() or not path.is_dir():
        return found, skipped
    top = git_top(path)
    if top:
        found[canon(top)] = {"path": top, "evidence": ["git.rev-parse"]}
        return found, skipped
    if not nearby:
        return found, skipped
    depth_limit = bounds["max_depth"]
    dirs_limit = bounds["max_directories"]
    seen = 0
    stack = [(path, 0)]
    while stack and seen < dirs_limit:
        current, depth = stack.pop()
        try:
            entries = list(os.scandir(current))
        except (OSError, PermissionError):
            skipped.append({"path": str(current), "reason": "inaccessible"})
            continue
        seen += 1
        for e in entries:
            if not e.is_dir(follow_symlinks=False):
                continue
            if e.name.lower() in SKIP_DIRS:
                skipped.append({"path": e.path, "reason": "excluded_directory"})
                continue
            child = Path(e.path)
            if e.name.lower() == ".git":
                continue
            if (child / ".git").exists():
                gt = git_top(child)
                if gt:
                    found[canon(gt)] = {"path": gt, "evidence": ["bounded_nearby_git_marker"]}
                else:
                    found[canon(child)] = {"path": str(child), "evidence": ["git_marker_unreadable"]}
            elif depth + 1 < depth_limit:
                stack.append((child, depth + 1))
    bounds.setdefault("scans", []).append({"root": str(path), "directories_examined": seen,
        "depth_limit": depth_limit, "directory_limit": dirs_limit,
        "limit_hit": bool(stack and seen >= dirs_limit)})
    return found, skipped


def parse_worktree_output(data: bytes) -> list[dict]:
    # -z uses NUL-delimited fields, with empty field between records. Field values
    # are parsed only for Git metadata; no status filenames are emitted.
    fields = data.decode("utf-8", "replace").split("\0")
    records, current = [], {}
    for field in fields:
        if not field:
            if current:
                records.append(current); current = {}
            continue
        if field.startswith("worktree "):
            if current:
                records.append(current)
            current = {"path": field[9:]}
        elif " " in field:
            k, v = field.split(" ", 1); current[k] = v
        else:
            current[field] = True
    if current:
        records.append(current)
    return records


def status_summary(path: str) -> dict:
    rc, out, err = run_git(path, "status", "--porcelain=v2", "--branch", "--ignored=matching", "-z", timeout=45)
    if rc:
        return {"state": "unknown", "error": err or f"git status exit {rc}"}
    fields = out.decode("utf-8", "replace").split("\0")
    tracked = untracked = ignored = 0
    artifacts = set()
    for field in fields:
        if not field or field.startswith("# "):
            continue
        if field.startswith("! "):
            ignored += 1
            name = Path(field[2:].rstrip("/\\")).name.casefold()
            if name in ARTIFACT_DIRS:
                artifacts.add(name)
        elif field.startswith("? "):
            untracked += 1
        elif field[:1] in {"1", "2", "u"}:
            tracked += 1
    dirty = tracked + untracked > 0
    return {"state": "dirty" if dirty else "clean", "tracked_entries": tracked,
            "untracked_entries": untracked, "ignored_entries": ignored,"observed_ignored_artifact_names":sorted(artifacts)}


def directory_bytes(path: Path, max_files: int = 5000) -> dict:
    total = count = 0
    limited = False
    try:
        stack = [path]
        while stack:
            d = stack.pop()
            with os.scandir(d) as entries:
                for e in entries:
                    if e.is_dir(follow_symlinks=False):
                        if e.name.lower() not in SKIP_DIRS:
                            stack.append(Path(e.path))
                    elif e.is_file(follow_symlinks=False):
                        if count >= max_files:
                            limited = True
                            stack.clear()
                            break
                        try:
                            total += e.stat(follow_symlinks=False).st_size; count += 1
                        except OSError:
                            limited = True
    except (OSError, PermissionError):
        limited = True
    return {"logical_bytes": total, "file_count": count, "incomplete": limited}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--codex-home", default=os.environ.get("CODEX_HOME", str(Path.home() / ".codex")))
    ap.add_argument("--output", help="write JSON to this path (does not alter repositories)")
    ap.add_argument("--max-depth", type=int, default=3)
    ap.add_argument("--max-directories", type=int, default=1500)
    ap.add_argument("--verbose", action="store_true", help="write phase counts to stderr")
    args = ap.parse_args()
    home = Path(args.codex_home).expanduser()
    configured, config_error = read_config(home)
    sqlite_entries, dbs = sqlite_roots(home)
    if args.verbose: print(f"sources: config={len(configured)} sqlite-paths={len(sqlite_entries)}", file=sys.stderr, flush=True)
    paths: dict[str, dict] = {}
    for p in configured: add_path(paths, p, "config.toml.projects")
    for item in sqlite_entries:
        if item.get("path"): add_path(paths, item["path"], item["source"])
    missing_configured = sorted(p for p in configured if not Path(p).exists())
    available_configured = len(configured) - len(missing_configured)
    managed = home / "worktrees"
    if managed.is_dir():
        try:
            for bucket in managed.iterdir():
                if bucket.is_dir():
                    try:
                        for child in bucket.iterdir():
                            if child.is_dir() or child.is_file(): add_path(paths, str(child), "codex.managed_worktree_bucket")
                    except OSError: pass
        except OSError: pass
    bounds = {"max_depth": max(1, args.max_depth), "max_directories": max(1, args.max_directories), "scans": []}
    skipped: list[dict] = []
    candidates: dict[str, dict] = {}
    root_availability = defaultdict(int)
    for key, item in paths.items():
        p = Path(item["path"])
        # The history database can contain many old cwd strings. Only a cwd
        # with a Git marker is a Git-like root; avoid launching git per turn.
        if set(item["sources"]) == {"sqlite.threads.cwd"} and not (p / ".git").exists():
            continue
        if not p.exists():
            root_availability["missing"] += 1
            continue
        root_availability["available"] += 1
        nearby = "config.toml.projects" in item["sources"] or "sqlite.project_roots" in item["sources"]
        found, skipped_here = discover_git(p, nearby, bounds)
        skipped.extend(skipped_here)
        for gitkey, repo in found.items():
            target = candidates.setdefault(gitkey, {"path": repo["path"], "evidence": [], "sources": []})
            target["evidence"] = sorted(set(target["evidence"] + repo["evidence"]))
            target["sources"] = sorted(set(target["sources"] + item["sources"]))
    if args.verbose: print(f"discovery: candidates={len(candidates)} scanned={len(bounds['scans'])}", file=sys.stderr, flush=True)
    # Include a SQLite cwd path even when its linked-worktree .git pointer is broken.
    git_like = []
    for item in sqlite_entries:
        p = Path(item.get("path", ""))
        if p and (p / ".git").exists() and not git_top(p):
            git_like.append({"path": str(p), "classification": "UNKNOWN", "reason": "git_marker_unreadable_or_prunable",
                             "sources": [item["source"]]})

    repo_cache: dict[str, list[dict]] = {}
    cached_containment: dict[tuple[str,str], bool | None] = {}
    entries: dict[str, dict] = {}
    sqlite_thread_paths = {canon(i["path"]) for i in sqlite_entries if i.get("source") == "sqlite.threads.cwd"}
    for key, repo in candidates.items():
        top = Path(repo["path"])
        rc, common_raw, err = run_git(top, "rev-parse", "--path-format=absolute", "--git-common-dir")
        if rc:
            continue
        common = common_raw.decode("utf-8", "replace").strip()
        common_key = canon(common)
        if common_key not in repo_cache:
            rc, worktrees_raw, err = run_git(top, "worktree", "list", "--porcelain", "-z")
            repo_cache[common_key] = parse_worktree_output(worktrees_raw) if rc == 0 else []
            if rc:
                skipped.append({"path": str(top), "reason": "git_worktree_list_failed"})
        for wt in repo_cache[common_key]:
            wtpath = wt.get("path", "")
            if not wtpath: continue
            wtkey = canon(wtpath)
            if wtkey in entries: continue
            exists = Path(wtpath).is_dir()
            status = status_summary(wtpath) if exists else {"state": "unknown", "error": "worktree path missing"}
            linked = canon(wtpath) != common_key and canon(wtpath) != canon(common)
            # Git common-dir is .git, whereas main root is its parent.
            # Git emits the main worktree first in porcelain worktree lists.
            main_path = repo_cache[common_key][0].get("path", "") if repo_cache[common_key] else ""
            main_rc, main_top_b = (0, main_path.encode("utf-8")) if main_path else run_git(top, "rev-parse", "--show-toplevel")[:2]
            main_key = canon(main_path) if main_path else (canon(main_top_b.decode("utf-8", "replace").strip()) if main_rc == 0 else "")
            linked = canon(wtpath) != main_key
            ownership = "CODEX_MANAGED" if canon(wtpath).startswith(canon(managed) + os.sep) else "UNKNOWN"
            if ownership != "CODEX_MANAGED": ownership = "USER_OWNED"
            if not exists:
                classification = "UNKNOWN"
            elif ownership == "USER_OWNED":
                classification = "USER_OWNED"
            elif not linked:
                classification = "USER_OWNED"
            elif status["state"] == "dirty" or status.get("ignored_entries",0)>0:
                classification = "DIRTY_WORKTREE"
            elif status["state"] == "unknown":
                classification = "UNKNOWN"
            else:
                classification = "UNKNOWN"
            record = {"path": os.path.abspath(wtpath), "repo_root": main_top_b.decode("utf-8", "replace").strip() if main_rc == 0 else str(top),
                      "common_git_dir": common, "branch": wt.get("branch"), "head": wt.get("HEAD"),
                      "detached": bool(wt.get("detached")), "locked": bool(wt.get("locked")),
                      "prunable": bool(wt.get("prunable")), "linked": linked, "ownership": ownership,
                      "classification": classification, "evidence": repo["evidence"], "sources": repo["sources"],
                      "git_status": status, "native_thread_cwd_matches": sum(1 for x in sqlite_thread_paths if x == wtkey),
                      "active_native_agent": "UNKNOWN", "active_process": "NOT_CHECKED"}
            if exists and linked and wt.get("HEAD"):
                remote_cache_key = common_key, wt["HEAD"]
                if remote_cache_key not in cached_containment:
                    ref_rc, refs, _ = run_git(top, "for-each-ref","--format=%(refname)","--contains",wt["HEAD"],"refs/remotes")
                    cached_containment[remote_cache_key] = bool(refs.strip()) if ref_rc == 0 else None
                record["cached_remote_contains_head"] = cached_containment[remote_cache_key]
            if exists and linked and ownership == "CODEX_MANAGED":
                record["assets"] = directory_bytes(Path(wtpath))
                rc, local_refs, _ = run_git(top, "branch", "--format=%(refname)", "--contains", wt.get("HEAD", ""))
                record["contained_by_local_branches"] = local_refs.decode("utf-8", "replace").splitlines() if rc == 0 else None
                rc, remote_refs, _ = run_git(top, "branch", "-r", "--format=%(refname)", "--contains", wt.get("HEAD", ""))
                record["contained_by_cached_remote_tracking_refs"] = remote_refs.decode("utf-8", "replace").splitlines() if rc == 0 else None
            entries[wtkey] = record
    if args.verbose: print(f"git: repositories={len(repo_cache)} worktrees={len(entries)}", file=sys.stderr, flush=True)
    # Missing roots from Git's worktree registration are explicit and never removed.
    for key, repo in candidates.items():
        top = Path(repo["path"])
        # Existing registered repositories were already represented via their worktree list.
        if not top.exists(): continue
    ordered = sorted(entries.values(), key=lambda x: x["path"].casefold())
    linked = [x for x in ordered if x.get("linked") and x.get("assets")]
    logical = sum(x["assets"]["logical_bytes"] for x in linked)
    # Reuse the Git index object identity to conservatively estimate duplicate checked-out bytes.
    file_maps = defaultdict(dict)
    for item in linked:
        base = Path(item["path"])
        try:
            for d, dirs, files in os.walk(base):
                dirs[:] = [x for x in dirs if x.lower() not in SKIP_DIRS]
                for name in files:
                    f = Path(d) / name
                    try:
                        rel = f.relative_to(base).as_posix(); st = f.stat(follow_symlinks=False)
                        file_maps[rel][item["path"]] = (st.st_size, st.st_mtime_ns)
                    except OSError: pass
        except OSError: pass
    duplicate_bytes = 0
    for by_path in file_maps.values():
        if len(by_path) < 2: continue
        signatures = defaultdict(int)
        for size, mtime in by_path.values(): signatures[(size, mtime)] += 1
        duplicate_bytes += sum(size * (n - 1) for (size, _), n in signatures.items() if n > 1)
    artifacts_by_checkout = defaultdict(int)
    for item in ordered:
        if item.get("linked"):
            for name in item.get("git_status",{}).get("observed_ignored_artifact_names",[]):
                artifacts_by_checkout[name] += 1
    result = {"schema_version": 1, "generated_at_epoch": int(time.time()), "read_only": True,
        "scope": {"codex_home": str(home), "config_project_roots": len(configured), "sqlite_databases_examined": dbs,
                  "sqlite_path_records": len(sqlite_entries), "managed_bucket_root": str(managed),
                  "nearby_bounds": bounds, "coverage_note": "Bounded directory discovery; inaccessible paths and excluded cache/vendor/build directories may contain additional repositories."},
        "config_error": config_error, "root_availability": {"unique_paths": dict(root_availability),
          "registered_config_roots": len(configured), "registered_config_available": available_configured,
          "registered_config_missing": len(missing_configured), "registered_config_missing_paths": missing_configured},
        "repositories_deduplicated_by_common_git_dir": len(repo_cache),
        "worktrees": ordered, "git_like_unknown_paths": git_like, "skipped": skipped,
        "linked_asset_totals": {"linked_worktrees": len(linked), "logical_bytes": logical,
          "ignored_artifact_names_by_linked_checkout":dict(sorted(artifacts_by_checkout.items())),
          "duplicate_bytes_estimate_same_relative_path_size_and_mtime": duplicate_bytes,
          "duplicate_method": "size+mtime heuristic, not content hash; estimate only"},
        "classification_policy": {"SAFE_TO_REMOVE": "requires separate ownership, publication and native/OS checks",
          "USER_OWNED": "outside verified lifecycle or repository primary worktree",
          "DIRTY_WORKTREE": "tracked, untracked or ignored content in a managed checkout",
          "UNPUBLISHED_WORK": "reported by cleanup after a verified remote ancestry check, not inferred from cached refs",
          "ACTIVE":"reported by cleanup when native or operating-system usage is detected",
          "UNKNOWN":"missing, inaccessible or unverified eligibility"}}
    output = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        out = Path(args.output); out.parent.mkdir(parents=True, exist_ok=True); out.write_text(output, encoding="utf-8")
    else:
        sys.stdout.write(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
