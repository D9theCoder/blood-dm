#!/bin/bash
# Makes the folders chromium and firefox from extension/, ready to load or pack. The sibling for Windows is tools/extension.ps1.
#
#   tools/linux/extension.sh [OUT [VERSION]]
#
# OUT is the folder for both, target/extension by default. VERSION is a release tag such as v0.4.0. Without it the manifests
# keep their own version.
set -eu

repo="$(cd "$(dirname "$0")/../.." && pwd)"
out="${1:-$repo/target/extension}"
number=""
if [ -n "${2:-}" ]; then
  [[ "$2" =~ ^v?([0-9]+\.[0-9]+\.[0-9]+)(-[0-9A-Za-z.-]+)?$ ]] || { echo "'$2' is not a version such as v0.4.0." >&2; exit 1; }
  # Browsers accept only numbers and dots.
  number="${BASH_REMATCH[1]}"
fi

make_folder() {
  local dest="$out/$1" name
  if [ -e "$dest" ]; then
    grep -qs '"name": "blood-dm"' "$dest/manifest.json" || { echo "'$dest' holds something else than the extension." >&2; exit 1; }
    find "$dest" -mindepth 1 -delete
  fi
  mkdir -p "$dest"
  for name in background.js popup.html popup.css popup.js src icons; do cp -R "$repo/extension/$name" "$dest/"; done
  if [ -n "$number" ]; then
    grep -q '^  "version": "[^"]*"' "$repo/extension/$2" || { echo "$2 has no version." >&2; exit 1; }
    sed "s/^  \"version\": \"[^\"]*\"/  \"version\": \"$number\"/" "$repo/extension/$2" > "$dest/manifest.json"
  else
    cp "$repo/extension/$2" "$dest/manifest.json"
  fi
  echo "$dest"
}
make_folder chromium manifest.json
make_folder firefox manifest.firefox.json
