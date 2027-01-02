#!/bin/bash
# Prepares a Claude Code cloud session. The environment's Setup script box gets the repository into /opt/gx/repo and runs this.
# It has to end within about 5 minutes, or its snapshot isn't kept. A part that fails is logged and never stops the session.
GX="$(cd "$(dirname "$0")/.." && pwd)"
export GX
exec > /var/log/gx-setup.log 2>&1
export DEBIAN_FRONTEND=noninteractive
LIMIT="${GX_LIMIT:-265}"
cd "$GX" || exit 0

part() {
  # `timeout 0` would mean no limit, so a part that comes too late still gets one second.
  local left=$((LIMIT - SECONDS))
  if timeout -k 5 $((left > 0 ? left : 1)) bash -c '. scripts/cloud-config.sh; '"$1"; then
    echo "OK $1 at ${SECONDS}s"
  else
    echo "FAILED $1 at ${SECONDS}s"
  fi
}

cat > /usr/local/bin/gx-ready <<READY
#!/bin/bash
export GX="$GX"
exec bash "$GX/scripts/cloud-build.sh" --ready
READY
cat > /usr/local/bin/gx-build <<BUILD
#!/bin/bash
export GX="$GX"
script="\$(git rev-parse --show-toplevel)/scripts/cloud-build.sh"
[ -f "\$script" ] || script="$GX/scripts/cloud-build.sh"
exec bash "\$script" "\$@"
BUILD
chmod +x /usr/local/bin/gx-ready /usr/local/bin/gx-build

mkdir -p "$HOME/.claude"
grep -qs gx-ready "$HOME/.claude/CLAUDE.md" || cat >> "$HOME/.claude/CLAUDE.md" <<'NOTE'

In the blood-dm repo on Linux, run `gx-ready` first. It installs nothing by hand: it gives the checkout a copy of the warm Blood store and prints any setup part that failed (details in /var/log/gx-setup.log).
- Inner loop: run `blood test <pkg>/src` for the changed package, or `blood test --engine vm` for pure packages. Skip check and lint there.
- `gx-build` runs the Linux gate once at the end of a task: guardrails, extension tests, `blood check`, `blood lint`, `blood lint --dead`, the tests that run on Linux, the command line program, the browser host and the window end to end, then a cache prune.
- It is a partial gate. The Win32 packages do not link on Linux, so say that they were not built or tested here and rely on Windows CI.
- For a command of your own, set `BLOOD_CC="$PWD/tools/linux/blood-cc"` first. Without it the packages with a window do not build.
- Never run two native Blood builds or test runs at the same time.
NOTE

part tools
part packages
part build
# AGENTS.md: keep the store trimmed after heavy builds.
part 'blood cache prune --max-gb 1'
echo "Setup ended at ${SECONDS}s"
exit 0
