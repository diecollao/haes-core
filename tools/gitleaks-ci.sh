#!/usr/bin/env bash
set -euo pipefail

mode="${1:?use source or artifact}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
scratch="$(mktemp -d "${RUNNER_TEMP:-/tmp}/haes-gitleaks.XXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
release="https://github.com/gitleaks/gitleaks/releases/download/v8.30.1"
asset="gitleaks_8.30.1_linux_x64.tar.gz"

cd "$scratch"
curl --fail --silent --show-error --location --proto '=https' "$release/$asset" --output "$asset"
curl --fail --silent --show-error --location --proto '=https' "$release/gitleaks_8.30.1_checksums.txt" --output checksums.txt
awk -v asset="$asset" '$2 == asset || $2 == "*" asset' checksums.txt | sha256sum --check --strict -
tar -xzf "$asset" gitleaks

case "$mode" in
  source)
    "$scratch/gitleaks" git --no-banner --redact=100 "$root"
    ;;
  artifact)
    archive="$root/dist/HAES-Core-$(<"$root/VERSION").zip"
    python3 -B "$root/tools/scan_release.py" --archive "$archive" --gitleaks "$scratch/gitleaks"
    ;;
  *) printf 'Unknown scan mode\n' >&2; exit 2 ;;
esac
