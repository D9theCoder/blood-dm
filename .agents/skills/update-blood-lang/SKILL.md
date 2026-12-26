---
name: update-blood-lang
description: >-
  Upgrade the Blood programming language compiler on Windows, sync the
  project-scoped Blood skill, review UPGRADE.md and api-diff.txt breaking
  changes, refresh package locks, and verify the blood-dm codebase after the
  upgrade. Use when the user asks to update Blood, upgrade the Blood compiler
  or toolchain, sync the Blood skill to a new release, or migrate blood-dm after
  a Blood version bump.
---

# Update Blood (`update-blood-lang`)

Upgrade the installed Blood (`0.x`) compiler on Windows x86-64, refresh this repository's project-scoped Blood skill, apply breaking-change migrations, and re-verify the workspace.

> **Windows rule:** On Windows, `blood update` is not the upgrade path. Always upgrade by re-running the official `tools/install/install.ps1` script from `anomalyco/blood`.

## Step 1: Check Current vs. Latest Release

1. Inspect the installed compiler and pinned project skill version:

   ```powershell
   $blood = Join-Path $env:LOCALAPPDATA "Programs\Blood\bin\blood.exe"
   & $blood --version
   Get-Content .agents/skills/blood/.version
   ```

2. Check recent releases on `anomalyco/blood` and verify the target release includes a Windows x86-64 archive (`blood-<ver>-windows-x86_64.zip`) and `SHA256SUMS.txt`:

   ```powershell
   gh release list -R anomalyco/blood -L 5
   gh release view <TAG> -R anomalyco/blood --json tagName,assets --jq '.tagName, (.assets[].name)'
   ```

   If `gh` is unavailable, query the GitHub Releases API via `curl.exe -fsSL https://api.github.com/repos/anomalyco/blood/releases/latest`.

3. If the latest release has **no** `windows-x86_64.zip`, stop and report it to the user (do not attempt an unrequested source cross-bootstrap unless asked).

4. If the target version matches the installed version, check whether `.agents/skills/blood/.version` is behind and sync if needed; otherwise report that Blood is already up to date.

## Step 2: Run the Official Windows Installer

1. If a resident Blood daemon is running, stop it first:

   ```powershell
   & $blood daemon stop 2>$null
   ```

2. Download `install.ps1` into a temporary directory, inspect it if needed, and run it for the target version (`latest` or explicit `X.Y.Z`):

   ```powershell
   $tmp = Join-Path $env:TEMP ("blood-upgrade-" + [guid]::NewGuid().ToString("N"))
   New-Item -ItemType Directory -Force -Path $tmp | Out-Null
   curl.exe -fsSL https://raw.githubusercontent.com/anomalyco/blood/HEAD/tools/install/install.ps1 -o "$tmp\install.ps1"
   pwsh -File "$tmp\install.ps1" -Version latest
   Remove-Item -Recurse -Force $tmp
   ```

   `install.ps1` verifies SHA-256 against `SHA256SUMS.txt` fail-closed, stages atomically, smoke-tests `blood.exe --version`, swaps `std-store`, and runs the Windows toolchain doctor (`clang.exe`, `lld-link.exe`, Windows SDK, MSVC Tools).

3. Confirm the new compiler version and check toolchain doctor output for any warnings:

   ```powershell
   & $blood --version
   ```

   Unset `$env:BLOOD_STD_STORE` if set in the session so `blood.exe` uses its newly installed `std-store`.

## Step 3: Sync the Project-Scoped Blood Skill & Read Migration Notes

1. Refresh `.agents/skills/blood/` from the newly installed toolchain:

   ```powershell
   pwsh -File tools/sync-blood-skill.ps1
   ```

2. Read the bundled release migration notes directly from the installation directory:
   - `%LOCALAPPDATA%\Programs\Blood\share\blood\migrations\UPGRADE.md`
   - `%LOCALAPPDATA%\Programs\Blood\share\blood\migrations\api-diff.txt`

3. Review the skill diff to spot new idioms, renamed `std` items, or changed traps:

   ```powershell
   git diff --stat .agents/skills/blood/
   git diff .agents/skills/blood/SKILL.md
   ```

4. Re-read any relevant built-in guides if `UPGRADE.md` mentions changes in those areas (inside the repository they run only after the pin is raised, see Step 4):

   ```powershell
   & $blood guide packages
   & $blood guide ffi
   & $blood guide ui
   & $blood guide traps
   ```

## Step 4: Update Manifests, Locks, and Store (When Workspace Exists)

Skip this step if the repository has no `workspace.blood` or `package.blood` yet.

1. Check `workspace.blood` and any `package.blood` manifests for pinned `toolchain` versions or `.Blood` dependencies. Raise the pins before any other command: Blood refuses a pin below its minimum (`0.0.23` takes nothing older than `0.0.23`).
2. Preview and refresh package locks:

   ```powershell
   & $blood pkg update --dry-run
   & $blood pkg lock
   & $blood pkg fetch
   ```

3. Blood keeps the store of this checkout in `%LOCALAPPDATA%\blood\cache\v1\ws\<key>\f<format>\`, and a version with another format starts a new one. If the Blood **store vintage** hash changed (compare `#store vintage` in `blood --version`) and the store refuses to open:
   - Remove its `<key>` directory (the file `origin` in it names the checkout; the store is rebuilt from source).
   - Remove a local `.blood/` directory too: `0.0.22` and older kept the store there, and newer versions ignore it.
   - Re-bind the checkout with `& $blood load .`.

## Step 5: Migrate Code & Run the Finish Gate

Skip code verification if no `.blood` packages exist yet; otherwise:

1. Run `& $blood check` and `& $blood lint --fix --dry-run` to identify syntax, API, or lint breaks introduced by the new release.
2. Apply minimal, idiomatic fixes matching `UPGRADE.md`, `api-diff.txt`, and `.agents/skills/blood/SKILL.md`. Never violate `AGENTS.md` architecture rules (keep FFI isolated; never switch external HTTPS to `pkg/tls`).
3. Run the full finish gate:

   ```powershell
   & $blood check
   & $blood lint
   & $blood test
   ```

   Also run `& $blood build` for binary targets (and any Phase 0 D3D12/FFI smoke checks if present).

## Step 6: Normalize Line Endings & Report

1. Ensure any modified `.blood`, `.md`, `.json`, `.ps1`, `.c`, or `.h` files keep **LF** (`\n`) line endings.
2. Report concisely to the user:
   - Old version -> new version (and store vintage change, if any).
   - Key breaking changes from `UPGRADE.md` / `api-diff.txt` relevant to `blood-dm`.
   - Whether `.agents/skills/blood/` was synced and what changed.
   - Results of `blood check`, `blood lint`, `blood test`, and `blood build` (or note if no `.blood` packages exist yet).
