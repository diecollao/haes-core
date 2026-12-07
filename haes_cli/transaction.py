"""Recoverable writes for a selected set of local HAES resources."""

import base64
import contextlib
import hashlib
import os
import stat
from pathlib import Path

import install
from .config import json_bytes, load_json


MAX_RESOURCE_BYTES = 8 * 1024 * 1024
MAX_STATE_BYTES = 32 * 1024 * 1024


def resource_limit(path):
    return MAX_STATE_BYTES if path.name in {"installation.json", "rollback.json"} else MAX_RESOURCE_BYTES


def checked(path, roots):
    path = Path(os.path.abspath(path))
    ancestors = [root for root in roots if path.is_relative_to(root)]
    if not ancestors:
        raise ValueError(f"Path outside the installation scope: {path}")
    root = max(ancestors, key=lambda item: len(item.parts))
    for part in (path, *path.parents):
        if not part.is_relative_to(root):
            break
        try:
            mode = part.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(mode.st_mode) or getattr(mode, "st_file_attributes", 0) & 0x400:
            raise ValueError(f"Linked path requires manual review: {part}")
        if part == path and not stat.S_ISREG(mode.st_mode):
            raise ValueError(f"Expected a regular file: {part}")
    return path


def read(path, roots):
    path = checked(path, roots)
    limit = resource_limit(path)
    try:
        with path.open("rb") as stream:
            data = stream.read(limit + 1)
    except FileNotFoundError:
        return None
    if len(data) > limit:
        raise ValueError(f"File exceeds the HAES managed resource limit: {path}")
    return data


def pack(data):
    if data is None:
        return None
    return {"sha256": hashlib.sha256(data).hexdigest(), "bytes": base64.b64encode(data).decode("ascii")}


def unpack(record):
    if record is None:
        return None
    data = base64.b64decode(record["bytes"], validate=True)
    if len(data) > MAX_STATE_BYTES or hashlib.sha256(data).hexdigest() != record["sha256"]:
        raise ValueError("HAES backup integrity check failed.")
    return data


def private_directory(path):
    path.mkdir(parents=True, exist_ok=True, mode=0o700)


@contextlib.contextmanager
def lock(state_home, roots):
    path = checked(state_home / "operation.lock", roots)
    private_directory(path.parent)
    with path.open("a+b") as stream:
        if not stream.tell():
            stream.write(b"\0")
            stream.flush()
        stream.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise ValueError("Another HAES operation is active.") from error
        try:
            yield
        finally:
            if os.name == "nt":
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)


def write(path, data, roots):
    path = checked(path, roots)
    if data is None:
        path.unlink(missing_ok=True)
    else:
        install.atomic_write(path, data)


def pending(journal, roots):
    journal = checked(journal, roots)
    if not journal.is_file():
        return None
    if journal.stat().st_size > 96 * 1024 * 1024:
        raise ValueError("HAES transaction journal is oversized.")
    state = load_json(journal.read_bytes())
    if state.get("schema") != "haes-transaction.v1" or state.get("state") not in ("applying", "committed"):
        raise ValueError("Invalid HAES transaction journal.")
    return state


def recover(journal, roots):
    state = pending(journal, roots)
    if state is None:
        return False
    snapshots = [(checked(item["path"], roots), unpack(item["before"]), unpack(item["after"]))
                 for item in state["paths"]]
    for path, before, after in snapshots:
        current = read(path, roots)
        if (state["state"] == "committed" and current != after) or current not in (before, after):
            raise ValueError(f"Interrupted HAES action conflicts with a later edit: {path}")
    if state["state"] == "applying":
        for path, before, after in reversed(snapshots):
            current = read(path, roots)
            if current not in (before, after):
                raise ValueError(f"File changed during HAES transaction recovery: {path}")
            if current == after:
                write(path, before, roots)
    journal.unlink()
    return True


def commit(journal, changes, roots):
    if pending(journal, roots):
        raise ValueError("Recover the interrupted HAES operation with doctor --recover.")
    snapshots = []
    for path, values in changes.items():
        before, after = values
        if after is not None and len(after) > resource_limit(path):
            raise ValueError(f"Planned resource exceeds the HAES managed resource limit: {path}")
        if read(path, roots) != before:
            raise ValueError(f"File changed while reviewing the HAES plan: {path}")
        if before != after:
            snapshots.append({"path": str(path), "before": pack(before), "after": pack(after)})
    if not snapshots:
        return
    state = {"schema": "haes-transaction.v1", "state": "applying", "paths": snapshots}
    data = json_bytes(state)
    if len(data) > 96 * 1024 * 1024:
        raise ValueError("HAES transaction exceeds the journal size limit.")
    write(journal, data, roots)
    try:
        for item in snapshots:
            path, before, after = Path(item["path"]), unpack(item["before"]), unpack(item["after"])
            if read(path, roots) != before:
                raise ValueError(f"File changed during HAES transaction: {path}")
            write(path, after, roots)
        state["state"] = "committed"
        write(journal, json_bytes(state), roots)
    except Exception:
        recover(journal, roots)
        raise
    journal.unlink()
