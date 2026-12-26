# blood-dm

[![CI](https://github.com/D9theCoder/blood-dm/actions/workflows/ci.yml/badge.svg)](https://github.com/D9theCoder/blood-dm/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/D9theCoder/blood-dm)](https://github.com/D9theCoder/blood-dm/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-crimson.svg)](LICENSE)

A native Windows 10/11 and Linux (x86-64), local-first, high-speed desktop download manager for every kind of file (archives, programs, documents, disk images, music and videos), written in Anomaly's [Blood](https://github.com/anomalyco/blood) programming language.

`blood-dm` combines a D3D12 GPU-accelerated desktop UI (`pkg/ui` + `pkg/motion`), an adaptive multi-connection download scheduler, zero-rebuild Windows NTFS sparse I/O, crash-safe `bsqlite` persistence, HLS/DASH remuxing, and Chromium + Firefox Manifest V3 browser integration—with zero Electron, zero Tauri, and zero local web dashboard.

## Quick Install (Windows x64)

1. **Desktop app:** [download the setup program](https://github.com/D9theCoder/blood-dm/releases/latest/download/blood-dm-setup-x64.exe) and run it. It needs no admin rights, connects the app to your browsers, and also installs updates.
2. **Browser extension:** download the zip for your browser from the [latest release](https://github.com/D9theCoder/blood-dm/releases/latest), extract it and load the folder. The setup program also puts this folder on your PC, so you can skip the zip.
   - **Chrome, Edge, Brave:** [steps](docs/install.md#chrome-edge-and-brave)
   - **Firefox:** [steps](docs/install.md#firefox). Firefox removes the extension when it closes.

See [docs/install.md](docs/install.md) for the portable version, other Firefox-based browsers, updates and uninstalling.

Optional tools (`ffmpeg.exe` for lossless MP4/MKV remuxing and `yt-dlp.exe` for video pages): install or update them in one click inside `blood-dm` (stored under `%LOCALAPPDATA%\blood-dm\tools\`), or point Settings / `PATH` to your own copies.

## Quick Install (Linux x64)

1. Download `blood-dm-<version>-linux-x64.tar.gz` from the [latest release](https://github.com/D9theCoder/blood-dm/releases/latest) and extract it.
2. Run `./install.sh` in its folder. It needs no root, connects the app to your browsers, and also installs updates.
3. Load the browser extension from `~/.local/lib/blood-dm/extension`, with the same [steps](docs/install.md#browser-extension) as on Windows.

It needs glibc 2.38 or newer (Ubuntu 24.04, Debian 13, Fedora 39 or later) and a graphics driver with Vulkan. See [docs/install.md](docs/install.md#linux).

## Architecture at a Glance

- **Native Desktop App (`pkg/ui` on D3D12 + `bsqlite`):** Black & crimson GPU-accelerated UI with live per-worker strand progress, speed telemetry, queue controls, battery-saver pause, Mark-of-the-Web preservation, and crash-safe resume persistence under `%LOCALAPPDATA%\blood-dm`.
- **Blood-Owned Headless Core Engine:** Pure, deterministically tested Blood scheduler (`engine/`, `caps: []`) featuring zero-extra-RTT start, dual-timescale EWMA adaptive leases, speed-weighted work-stealing, closed-loop adaptive concurrency, connection-isolation vs. HTTP/2-3 multiplexing with multi-IP CDN fan-out, and endgame tail hedging.
- **Zero-Rebuild Windows NTFS Disk I/O:** Coalesced aligned write buffers with `CURL_WRITEFUNC_PAUSE` backpressure, sparse pre-sized files (`FSCTL_SET_SPARSE` with non-NTFS fallback), positioned `OVERLAPPED` writes, `FlushFileBuffers` before SQLite checkpointing, and atomic rename on completion.
- **Mature HTTPS Transport via FFI:** External HTTP/TLS traffic runs behind a typed Blood service backed by `libcurl` (`curl_multi`, HTTP/2 & HTTP/3) over tightly isolated FFI—never Blood's unaudited pre-alpha `pkg/tls`. Blood's `pkg/http` is used only for the authenticated `127.0.0.1` IPC server and local test mocks.
- **Media & Browser Pipeline:** Manifest V3 extension (shared source for Chromium & Firefox) with a compact IDM-style download icon on videos (on by default, toggleable globally and per-site) that opens an inline quality menu and starts the chosen quality in the background, multi-signal non-DRM media sniffing (YouTube SABR/UMP, DOM `<video>`/`<audio>`, HLS/DASH, progressive streams), a list of every downloadable file on the page, IDM-style download interception for every file type, also for files that a page makes itself, with a small confirmation window over the browser (no Save As race, never a web page instead of the file), Native Messaging auto-launch + constant-time bearer-token IPC, live session handoff & silent token refresh, smart 4-tier URL resolution (`webpage/` HTML scanner + `extract/` `yt-dlp`), concurrent HLS/DASH fetching, lossless `ffmpeg.exe` remuxing, and 1-click managed tool installs (`kit/`).

See [PRODUCT.md](PRODUCT.md) for the full specification, architecture tradeoffs, and design details.

## Build from Source (Windows Prerequisites)

- **OS:** 64-bit Windows 10 or 11 (x86-64 with AVX2)
- **Blood Compiler:** `0.0.23` (`blood.exe` installed via `anomalyco/blood` `install.ps1`)
- **LLVM:** Clang 16+ with `lld-link.exe` and `llvm-dlltool.exe` (`winget install LLVM.LLVM`)
- **Visual Studio Build Tools:** C++ x64 desktop workload
- **Node.js:** 20+ (for browser extension tests)
- **Pinned Windows SDK & libcurl:** installed locally into `third_party/build/` (no admin rights) by `tools/setup-winsdk.ps1` and `tools/setup-curl.ps1`

```powershell
pwsh -File tools/setup-winsdk.ps1   # once (pinned Windows SDK 10.0.26100.9457)
pwsh -File tools/setup-curl.ps1     # once (pinned curl.se 8.24.0_4 Win64)
pwsh -File tools/setup-inno.ps1     # once, only to package a release (pinned Inno Setup 6.7.4)
. .\tools\env.ps1                   # each session: Blood, LLVM, SDK & libcurl on PATH/INCLUDE/LIB

blood pkg fetch                     # once, and when package.lock changes
blood check
blood lint
blood test                          # 707 tests across all Blood packages
blood test --skip-tag slow          # The same without the one test that builds and compiles for 15 s
pwsh -File tools/test-fast.ps1      # Only packages that changed since origin/main, and those that use them
blood bench queue app/core          # Microbenchmarks of the queue and the window's model
python tools/measure-app.py EXE     # CPU cycles of the running app, and how fast it answers the browser
node --test "extension/test/*.test.mjs"  # Chromium & Firefox MV3 extension tests
python tools/check-guardrails.py    # LF & architectural boundary checks

# Build & install locally for the current user:
pwsh -File tools/install.ps1 -Build

# Or package the setup program and the release archives into dist/<version>/:
pwsh -File tools/package-release.ps1 -Version v0.1.0
pwsh -File tools/test-installer.ps1 -Setup dist/v0.1.0/blood-dm-setup-x64.exe  # Installs, checks and uninstalls it
```

A tag such as `v0.5.0` makes a release. `v0.5.0-beta.1` makes a pre-release.

## Build from Source (Linux)

Debian and Ubuntu, x86-64. `setup.sh` installs Clang 19, the libraries, wgpu-native 29.0.1.1 (pinned by its SHA-256) and what the tests need. The Blood compiler comes from `install.sh` in `anomalyco/blood`.

```bash
tools/linux/setup.sh                        # once
export BLOOD_CC="$PWD/tools/linux/blood-cc" # each session: Blood 0.0.23 cannot link a window without it
blood pkg fetch
. scripts/cloud-config.sh
build                                       # guardrails, extension tests, check, lint, and all tests that need no Windows
end_to_end                                  # the CLI, the browser host and the window, as real programs
tools/linux/package.sh v0.0.1               # the archive, into dist/v0.0.1/
python3 tools/linux/test-install.py dist/v0.0.1/blood-dm-v0.0.1-linux-x64.tar.gz
```

## Delivery Status

- [x] **Phase 0 — Windows Toolchain Smoke Test:** `smoke/ffi` C FFI + `smoke/ui` D3D12 window verified on Windows x86-64.
- [x] **Phase 1 — Core Scheduler & Deterministic Simulation:** Pure Blood `engine/`, `sim/`, `loopback/`, `bench/` with property & deterministic tests.
- [x] **Phase 2 — FFI Transport, NTFS Sparse I/O & `bsqlite`:** `transport/curl`, `disk/win32`, `store`, `power`, `download`, and `cli`.
- [x] **Phase 3 — Native `pkg/ui` Desktop App & Local IPC:** `app/`, `app/core/`, `queue/`, `ipc/`, `ipc/win32`, `system/`, `system/win32`.
- [x] **Phase 4 — HLS/DASH & Remuxing Pipeline:** `media/`, `stream/`, `remux/`, `extract/`, `film/` verified end-to-end with `ffmpeg.exe`.
- [x] **Phase 5 — Manifest V3 Browser Extension (Chromium & Firefox):** `extension/`, `host/`, `tools/install.ps1` verified end-to-end in Edge and Firefox.

## Repository Layout

```text
app/ & app/core/        # Native D3D12 desktop app (pkg/ui + pkg/motion)
cli/                    # Headless CLI harness & crash-safe resume driver
host/                   # Native Messaging host for Chrome, Edge, Brave & Firefox
engine/                 # Pure Blood scheduler (EWMA work-stealing, adaptive concurrency, hedging)
download/ & queue/      # Download driver, multi-file queue, bandwidth caps, checksum & battery rules
transport/ & curl/      # Typed Transport service + isolated libcurl (curl_multi) C shim
disk/ & disk/win32/     # Typed Disk service + Win32 NTFS sparse OVERLAPPED I/O
disk/linux/             # The same over pwrite, sparse files and renameat2
store/                  # bsqlite persistence & crash-safe byte-range checkpoints
ipc/ & ipc/win32/       # Authenticated 127.0.0.1 HTTP server + user-ACL bearer token vault
ipc/linux/              # The vault as files that only the user can read
power/                  # Handle-based PowerCreateRequest sleep lock + suspend checkpoint hook, logind on Linux
system/ & system/win32/ # Single-instance mutex, CNG SHA-256/AES-128, MOTW, sandboxed runner
system/linux/           # The same over a socket, libcrypto and extended attributes; desktop/ has the tray and windows
media/ stream/ remux/   # HLS/DASH parsers, parallel segment fetcher, ffmpeg remuxer
webpage/ kit/           # Pure-Blood HTML/share-link scanner & managed yt-dlp/ffmpeg installer
extract/ & film/        # yt-dlp page extractor (with short-lived cookie handoff) & stream orchestrator
sim/ loopback/ bench/   # Deterministic network simulator & real-socket loopback benchmark suite
extension/              # Shared Manifest V3 extension (Chromium + Firefox) + Node test suite
smoke/                  # Phase 0 C FFI and D3D12 UI smoke packages
assets/                 # App icon (from tools/make-icons.py) and bundled Inter + OpenMono fonts
installer/              # Inno Setup script of blood-dm-setup-x64.exe
docs/                   # Install guide, design references
tools/                  # Toolchain setup, env, installer, release packager & guardrail scripts; linux/ has those for Linux
.github/workflows/      # Windows x64 & Linux x64 CI, tagged release workflows
AGENTS.md / PRODUCT.md  # Coding-agent rules & full product specification
```

## Working with Coding Agents

This repository includes project-scoped skills for Blood development and upgrades:
- **Vendor-agnostic (Antigravity, Codex, OpenCode, Cursor, Copilot):** [AGENTS.md](AGENTS.md), [.agents/skills/blood/SKILL.md](.agents/skills/blood/SKILL.md), and [.agents/skills/update-blood-lang/SKILL.md](.agents/skills/update-blood-lang/SKILL.md)
- **Claude Code:** [CLAUDE.md](CLAUDE.md), [.claude/skills/blood/SKILL.md](.claude/skills/blood/SKILL.md), and [.claude/skills/update-blood-lang/SKILL.md](.claude/skills/update-blood-lang/SKILL.md)

To upgrade Blood on Windows and migrate the repo, invoke the `update-blood-lang` skill (or run `pwsh -File tools/sync-blood-skill.ps1` after installing a new Blood release).

## License

MIT — see [LICENSE](LICENSE). The bundled [Inter](https://github.com/rsms/inter) and OpenMono fonts are licensed under the SIL Open Font License 1.1 — see [Inter-LICENSE.txt](assets/fonts/Inter-LICENSE.txt) and [OpenMono-LICENSE.txt](assets/fonts/OpenMono-LICENSE.txt).
