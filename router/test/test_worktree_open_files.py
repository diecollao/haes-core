"""Windows-only fixture tests; all files are disposable temporary fixtures."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

SCRIPT = Path(__file__).parents[1] / "scripts" / "worktree-open-files.py"
if os.name == "nt":
    spec = importlib.util.spec_from_file_location("worktree_open_files", SCRIPT)
    checker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(checker)


@unittest.skipIf(os.name == "nt", "The unsupported-platform fallback is for POSIX")
class UnsupportedPlatformTests(unittest.TestCase):
    def test_probe_reports_unknown_without_claiming_removal_safety(self):
        with tempfile.TemporaryDirectory(prefix="haes-wt-posix-") as tmp:
            process = subprocess.run([sys.executable, str(SCRIPT), tmp], capture_output=True, text=True)
            self.assertEqual(process.returncode, 2)
            self.assertEqual(json.loads(process.stdout), {"status": "UNKNOWN", "reason": "windows_only"})


@unittest.skipUnless(os.name == "nt", "Windows CreateFileW semantics required")
class WorktreeOpenFilesTests(unittest.TestCase):
    def run_checker(self, path):
        p = subprocess.run([sys.executable, str(SCRIPT), str(path)], capture_output=True, text=True)
        return p.returncode, json.loads(p.stdout)

    def test_idle_fixture_with_directories_and_no_alternate_streams_reports_clear(self):
        with tempfile.TemporaryDirectory(prefix="haes-wt-check-") as tmp:
            root = Path(tmp)
            (root / "ordinary.txt").write_text("fixture")
            (root / "empty").mkdir()
            code, report = self.run_checker(root)
            self.assertEqual(report["status"], "CLEAR", report)
            self.assertEqual(report["logical_bytes"], 7)
            self.assertEqual(code, 0)

    def test_open_exclusive_file_in_separate_process_reports_active(self):
        with tempfile.TemporaryDirectory(prefix="haes-wt-check-") as tmp:
            root = Path(tmp)
            target = root / "held.txt"
            target.write_text("held")
            child = r'''
import ctypes, sys, time
from ctypes import wintypes
k=ctypes.WinDLL("kernel32", use_last_error=True)
f=k.CreateFileW
f.argtypes=[wintypes.LPCWSTR,wintypes.DWORD,wintypes.DWORD,wintypes.LPVOID,wintypes.DWORD,wintypes.DWORD,wintypes.HANDLE]
f.restype=wintypes.HANDLE
h=f(sys.argv[1],0x80000000,0,None,3,0,None)
print("ready" if h != ctypes.c_void_p(-1).value else "failed", flush=True)
if h != ctypes.c_void_p(-1).value: time.sleep(30); k.CloseHandle(h)
'''
            proc = subprocess.Popen([sys.executable, "-c", child, str(target)], stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, text=True)
            try:
                self.assertEqual(proc.stdout.readline().strip(), "ready")
                _, report = self.run_checker(root)
                self.assertEqual(report["status"], "ACTIVE", report)
                self.assertIn(target.name.casefold(), [Path(x).name.casefold() for x in report["active_paths"]])
            finally:
                proc.kill()
                proc.wait(timeout=5)
                proc.communicate()

    def test_separate_process_current_directory_probe_records_observed_limit(self):
        """Record whether cwd blocks this probe; no false guarantee is encoded."""
        with tempfile.TemporaryDirectory(prefix="haes-wt-cwd-") as tmp:
            root = Path(tmp)
            proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"], cwd=root)
            try:
                _, report = self.run_checker(root)
                self.assertIn(report["status"], ("ACTIVE", "CLEAR", "UNKNOWN"), report)
                self.assertIn("compatible shared handles are invisible.", " ".join(report["limitations"]))
                self.assertEqual(report["status"], "ACTIVE", report)
                self.assertIn(root.name.casefold(), [Path(x).name.casefold() for x in report["active_paths"]])
                print("cwd_probe_status=" + report["status"])
            finally:
                proc.kill()
                proc.wait(timeout=5)

    def test_reparse_point_is_preserved_as_unknown(self):
        with tempfile.TemporaryDirectory(prefix="haes-wt-link-") as tmp:
            root = Path(tmp)
            target = root / "target.txt"
            target.write_text("data")
            link = root / "link.txt"
            try:
                link.symlink_to(target)
            except (OSError, NotImplementedError):
                self.skipTest("symlink creation unavailable")
            report = checker.scan(root)
            self.assertEqual(report["status"], "UNKNOWN")
            self.assertTrue(any(x.startswith("reparse_point:") for x in report["uncertainties"]))

    def test_alternate_stream_is_preserved_as_unknown(self):
        with tempfile.TemporaryDirectory(prefix="haes-wt-stream-") as tmp:
            root = Path(tmp)
            ordinary = root / "note.txt"
            ordinary.write_text("visible")
            try:
                Path(str(ordinary) + ":private").write_text("stream")
            except OSError as e:
                self.skipTest(f"alternate stream creation unavailable: {e}")
            report = checker.scan(root)
            self.assertEqual(report["status"], "UNKNOWN")
            self.assertTrue(any(x.startswith("alternate_stream:") for x in report["uncertainties"]))


if __name__ == "__main__":
    unittest.main()
