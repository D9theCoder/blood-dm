#!/bin/bash
# gx-ready (--ready): fetches the locked packages and gives the checkout a copy of the Blood store that setup warmed.
# gx-build: runs the Linux gate in the checkout. See cloud-config.sh for what it leaves out.
GX="${GX:?run this as gx-build or gx-ready}"
say() { echo "== $* (${SECONDS}s)"; }

cd "$(git rev-parse --show-toplevel)" || exit 1
. "$([ -f scripts/cloud-config.sh ] && echo . || echo "$GX")/scripts/cloud-config.sh"

# One native build at a time (AGENTS.md).
exec 9> /tmp/gx-build.lock
flock -n 9 || { echo "Another gx-build or gx-ready is running"; exit 1; }

# Blood keeps the store of each checkout in a folder of its own, outside the checkout. The file `origin` names the checkout.
STORES="${BLOOD_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/blood}/v1/ws"
store_of() {
  local origin
  origin="$(grep -lsF "\"physical_path\":\"$1\"" "$STORES"/*/origin)" && dirname "$origin"
}

# A new checkout starts with a copy of the store of $GX. It is content-addressed, so it stays useful when the sources
# differ from the ones setup built.
warm_store() {
  local from to
  from="$(store_of "$(cd "$GX" && pwd -P)")" || return 0
  store_of "$(pwd -P)" > /dev/null && return 0
  # Any command that reads the code makes the folder. This is a cheap one.
  blood show --sig engine.VERSION > /dev/null 2>&1
  to="$(store_of "$(pwd -P)")" || return 0
  compgen -G "$from/f*" > /dev/null || return 0
  rm -rf "$to"/f* && cp -a "$from"/f* "$to"/
}

if [ "$1" = --ready ]; then
  (packages && warm_store) || exit 1
  say "The repository is ready"
  grep '^FAILED' /var/log/gx-setup.log
  exit 0
fi

(tools && packages && warm_store) || exit 1
say "Running the Linux gate"
(build && end_to_end) 9>&- || { say "The gate failed"; exit 1; }
blood cache prune --max-gb 1
say "Done. Not covered here: the Win32 packages"
