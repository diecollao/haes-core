#!/usr/bin/env python3
"""Conservative Windows sharing-violation probe for a worktree.

Read-only. CLEAR means only that exclusive CreateFileW probes succeeded for
enumerated ordinary files/directories at scan time; it is not proof that no
process has the worktree as its CWD or has share-compatible handles open.
"""
from __future__ import annotations

import argparse
import ctypes
import json
import os
import sys
from ctypes import wintypes
from pathlib import Path

if os.name != "nt":
    print(json.dumps({"status": "UNKNOWN", "reason": "windows_only"}))
    raise SystemExit(2)

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
CreateFileW = kernel32.CreateFileW
CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                        wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD,
                        wintypes.HANDLE]
CreateFileW.restype = wintypes.HANDLE
CloseHandle = kernel32.CloseHandle
CloseHandle.argtypes = [wintypes.HANDLE]

GENERIC_READ = 0x80000000
OPEN_EXISTING = 3
FILE_FLAG_BACKUP_SEMANTICS = 0x02000000
FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000
INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
FILE_ATTRIBUTE_REPARSE_POINT = 0x400
FILE_ATTRIBUTE_DIRECTORY = 0x10
ERROR_SHARING_VIOLATION = 32
ERROR_LOCK_VIOLATION = 33

class FILE_STANDARD_INFO(ctypes.Structure):
    _fields_ = [("AllocationSize", ctypes.c_longlong), ("EndOfFile", ctypes.c_longlong),
                ("NumberOfLinks", wintypes.DWORD), ("DeletePending", ctypes.c_ubyte),
                ("Directory", ctypes.c_ubyte)]


GetFileInformationByHandleEx = kernel32.GetFileInformationByHandleEx
GetFileInformationByHandleEx.argtypes = [wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD]
GetFileInformationByHandleEx.restype = wintypes.BOOL

class WIN32_FIND_STREAM_DATA(ctypes.Structure):
    _fields_ = [("StreamSize", ctypes.c_longlong), ("cStreamName", wintypes.WCHAR * (260 + 36))]
FindFirstStreamW = kernel32.FindFirstStreamW
FindFirstStreamW.argtypes = [wintypes.LPCWSTR, ctypes.c_int, ctypes.POINTER(WIN32_FIND_STREAM_DATA), wintypes.DWORD]
FindFirstStreamW.restype = wintypes.HANDLE
FindNextStreamW = kernel32.FindNextStreamW
FindNextStreamW.argtypes = [wintypes.HANDLE, ctypes.POINTER(WIN32_FIND_STREAM_DATA)]
FindNextStreamW.restype = wintypes.BOOL
FindClose = kernel32.FindClose
FindClose.argtypes = [wintypes.HANDLE]
ERROR_HANDLE_EOF = 38

def stream_uncertainty(path: Path) -> list[str]:
    data = WIN32_FIND_STREAM_DATA()
    h = FindFirstStreamW(str(path), 0, ctypes.byref(data), 0)
    if h == INVALID_HANDLE_VALUE:
        err = ctypes.get_last_error()
        return [] if err == ERROR_HANDLE_EOF else [f"stream_enumeration_failed:{path}:winerror={err}"]
    issues = []
    try:
        while True:
            name = data.cStreamName
            if name not in ("::$DATA",):
                issues.append(f"alternate_stream:{path}:{name}")
            if not FindNextStreamW(h, ctypes.byref(data)):
                err = ctypes.get_last_error()
                if err != ERROR_HANDLE_EOF:
                    issues.append(f"stream_enumeration_incomplete:{path}:winerror={err}")
                break
    finally:
        FindClose(h)
    return issues

def exclusive_probe(path: Path, directory: bool) -> tuple[str, int | None]:
    flags = FILE_FLAG_OPEN_REPARSE_POINT | (FILE_FLAG_BACKUP_SEMANTICS if directory else 0)
    h = CreateFileW(str(path), GENERIC_READ, 0, None, OPEN_EXISTING, flags, None)
    if h == INVALID_HANDLE_VALUE:
        err = ctypes.get_last_error()
        return ("ACTIVE" if err in (ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION) else "UNKNOWN", err)
    CloseHandle(h)
    return "CLEAR", None

def scan(root: Path, max_entries: int = 100_000, max_depth: int = 64) -> dict:
    result = {"status": "CLEAR", "root": str(root), "files": 0, "directories": 0,
              "logical_bytes": 0, "allocated_bytes": 0, "allocated_bytes_complete": True,
              "probes": 0, "active_paths": [], "unknown_paths": [], "uncertainties": []}
    try:
        original = root.absolute()
        if original.lstat().st_file_attributes & FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("reparse_point")
        root = original.resolve(strict=True)
        if not root.is_dir():
            raise ValueError("not_a_directory")
    except Exception as e:
        return {**result, "status": "UNKNOWN", "uncertainties": [f"root:{type(e).__name__}"]}

    # Limit report cardinality as well as traversal work.
    result["active_count"] = 0
    result["unknown_count"] = 0
    result["report_truncated"] = False
    def uncertain(value):
        if len(result["uncertainties"]) < 256:
            result["uncertainties"].append(value)
        else:
            result["report_truncated"] = True
    def active(path):
        result["active_count"] += 1
        if len(result["active_paths"]) < 256:
            result["active_paths"].append(str(path))
        else:
            result["report_truncated"] = True
    def unknown(item):
        result["unknown_count"] += 1
        if len(result["unknown_paths"]) < 256:
            result["unknown_paths"].append(item)
        else:
            result["report_truncated"] = True
    for issue in stream_uncertainty(root):
        uncertain(issue)
    stack = [(root, 0)]
    visited = 0
    while stack:
        directory, depth = stack.pop()
        state, err = exclusive_probe(directory, True)
        result["probes"] += 1
        result["directories"] += 1
        if state == "ACTIVE":
            active(directory)
        elif state != "CLEAR":
            unknown({"path": str(directory), "winerror": err})
        try:
            entries = list(os.scandir(directory))
        except OSError as e:
            unknown({"path": str(directory), "error": type(e).__name__})
            continue
        for entry in entries:
            visited += 1
            if visited > max_entries:
                uncertain("entry_limit_exceeded")
                stack.clear()
                break
            p = Path(entry.path)
            try:
                st = entry.stat(follow_symlinks=False)
            except OSError as e:
                unknown({"path": str(p), "error": type(e).__name__})
                continue
            if st.st_file_attributes & FILE_ATTRIBUTE_REPARSE_POINT:
                uncertain(f"reparse_point:{p}")
                continue
            is_dir = bool(st.st_file_attributes & FILE_ATTRIBUTE_DIRECTORY)
            for issue in stream_uncertainty(p):
                uncertain(issue)
            if not is_dir:
                result["files"] += 1
                result["logical_bytes"] += st.st_size
                info = FILE_STANDARD_INFO()
                h = CreateFileW(str(p), GENERIC_READ, 0x1 | 0x2 | 0x4, None, OPEN_EXISTING,
                                FILE_FLAG_OPEN_REPARSE_POINT, None)
                if h != INVALID_HANDLE_VALUE:
                    try:
                        if not GetFileInformationByHandleEx(h, 1, ctypes.byref(info), ctypes.sizeof(info)):
                            result["allocated_bytes_complete"] = False
                            uncertain(f"file_metadata_unknown:{p}:winerror={ctypes.get_last_error()}")
                        elif info.DeletePending or info.NumberOfLinks != 1 or info.AllocationSize < 0:
                            uncertain(f"file_metadata_unsafe:{p}")
                        else:
                            result["allocated_bytes"] += info.AllocationSize
                    finally:
                        CloseHandle(h)
                else:
                    result["allocated_bytes_complete"] = False
                    uncertain(f"hardlink_status_unknown:{p}:winerror={ctypes.get_last_error()}")
            state, err = exclusive_probe(p, is_dir)
            result["probes"] += 1
            if state == "ACTIVE":
                active(p)
            elif state != "CLEAR":
                unknown({"path": str(p), "winerror": err})
            if is_dir:
                if depth >= max_depth:
                    uncertain(f"depth_limit:{p}")
                else:
                    stack.append((p, depth + 1))

    if result["active_count"]:
        result["status"] = "ACTIVE"
    elif result["unknown_paths"] or result["uncertainties"] or not result["allocated_bytes_complete"]:
        result["status"] = "UNKNOWN"
    result["limitations"] = [
        "CLEAR only means exclusive probes succeeded at scan time; compatible shared handles are invisible.",
        "A process CWD alone may not block the probe; Windows exposes no reliable mapping from arbitrary open handles to this directory via this check.",
        "Logical and allocated byte totals cover ordinary file data only; directories, alternate streams, and reparse targets are excluded."
    ]
    return result

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("worktree", type=Path)
    ap.add_argument("--max-entries", type=int, default=100_000)
    ap.add_argument("--max-depth", type=int, default=64)
    a = ap.parse_args()
    if a.max_entries < 1 or a.max_entries > 1_000_000 or a.max_depth < 0 or a.max_depth > 256:
        ap.error("bounds must be max-entries 1..1000000 and max-depth 0..256")
    r = scan(a.worktree, a.max_entries, a.max_depth)
    print(json.dumps(r, ensure_ascii=False, separators=(",", ":")))
    return {"CLEAR": 0, "ACTIVE": 1, "UNKNOWN": 2}[r["status"]]

if __name__ == "__main__":
    raise SystemExit(main())
