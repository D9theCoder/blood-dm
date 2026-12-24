#!/bin/bash
# gx-ready (--ready): copies the Blood store that setup warmed into the checkout and fetches the locked packages.
# gx-build: runs the Linux gate in the checkout. See cloud-config.sh for what it leaves out.
GX="${GX:?run this as gx-build or gx-ready}"
say() { echo "== $* (${SECONDS}s)"; }

cd "$(git rev-parse --show-toplevel)" || exit 1
. "$([ -f scripts/cloud-config.sh ] && echo . || echo "$GX")/scripts/cloud-config.sh"

# One native build at a time (AGENTS.md).
exec 9> /tmp/gx-build.lock
flock -n 9 || { echo "Another gx-build or gx-ready is running"; exit 1; }

# The store is content-addressed, so it stays useful when the sources differ from the ones setup built.
if [ ! -e .blood ] && [ -d "$GX/.blood" ]; then cp -a "$GX/.blood" .blood || exit 1; fi

if [ "$1" = --ready ]; then
  (packages) || exit 1
  say "The repository is ready"
  grep '^FAILED' /var/log/gx-setup.log
  exit 0
fi

(tools && packages) || exit 1
say "Running the Linux gate"
(build) 9>&- || { say "The gate failed"; exit 1; }
blood cache prune --max-gb 1
say "Done. Not covered here: app, CLI and Win32 packages"
