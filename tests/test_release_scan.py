from io import BytesIO
import hashlib
import json
from pathlib import Path
import sys
import unittest
from zipfile import ZipFile


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from scan_release import scan, verify_manifest


def zip_bytes(files):
    stream = BytesIO()
    with ZipFile(stream, "w") as archive:
        for name, text in files.items():
            archive.writestr(name, text)
    return stream.getvalue()


class ReleaseScanTest(unittest.TestCase):
    def test_scans_first_party_nested_runtime_and_accepts_clean_source(self):
        runtime = zip_bytes({"scripts/source.mjs": "export const value = 1;\n"})
        count, violations = scan(zip_bytes({"README.md": "Example usage", "payload/router-runtime.zip": runtime}), [])
        self.assertEqual(count, 3)
        self.assertEqual(violations, [])

    def test_rejects_credentials_history_unsafe_paths_and_excluded_marker(self):
        count, violations = scan(zip_bytes({
            "auth.json": "{}",
            "sessions/run.jsonl": "{}",
            "../outside": "fixture",
            "src/test.ts": "local-only-marker",
        }), [b"local-only-marker"])
        self.assertEqual(count, 3)
        self.assertEqual(len(violations), 4)

    def test_artifact_manifest_checks_actual_archive_and_runtime_bytes(self):
        payload = b"export const value = 1;\n"
        runtime = zip_bytes({"dist/example.js": payload})
        manifest = {"schema": "haes-core-package.v1",
                    "files": {"payload/router-runtime.zip": hashlib.sha256(runtime).hexdigest()},
                    "runtimeFiles": ["dist/example.js"],
                    "runtimeHashes": {"dist/example.js": hashlib.sha256(payload).hexdigest()}}
        package = lambda: zip_bytes({"manifest.json": json.dumps(manifest), "payload/router-runtime.zip": runtime})
        verify_manifest(package())
        manifest["runtimeHashes"]["dist/example.js"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "Runtime hash mismatch"):
            verify_manifest(package())
