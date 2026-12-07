"""Exercise the installer from a fresh extraction of the built release."""
import os
from pathlib import Path, PurePosixPath
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]


def main():
    version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
    archive = Path(sys.argv[1]).resolve() if len(sys.argv) == 2 else ROOT / "dist" / f"HAES-Core-{version}.zip"
    with TemporaryDirectory(prefix="haes-release-test-", dir=os.environ.get("HAES_TEST_SCRATCH")) as temporary:
        extracted = Path(temporary) / "package"
        with ZipFile(archive) as bundle:
            for member in bundle.infolist():
                path = PurePosixPath(member.filename)
                if path.is_absolute() or ".." in path.parts or ":" in member.filename or "\\" in member.filename:
                    raise ValueError(f"Unsafe release entry: {member.filename}")
            bundle.extractall(extracted)
        for pattern in ("test_installation.py", "test_cli.py", "test_claude_adapter.py"):
            subprocess.run(
                [sys.executable, "-B", "-m", "unittest", "discover", "-s", "tests", "-p", pattern, "-v"],
                cwd=extracted, check=True,
            )


if __name__ == "__main__":
    main()
