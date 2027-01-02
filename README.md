<p align="center">
  <img src="docs/images/banner.png" alt="blood-dm — a fast, native download manager for Windows and Linux" width="100%">
</p>

<p align="center">
  <a href="https://github.com/D9theCoder/blood-dm/actions/workflows/ci.yml"><img src="https://github.com/D9theCoder/blood-dm/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/D9theCoder/blood-dm/releases"><img src="https://img.shields.io/github/v/release/D9theCoder/blood-dm" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-crimson.svg" alt="License: MIT"></a>
</p>

A native, GPU-accelerated download manager for **Windows 10/11 (D3D12)** and **Linux (Vulkan, x64)**, written in [Blood](https://github.com/anomalyco/blood). Paste a link or let your browser hand it over: it gets the most from your connection, resumes cleanly after a crash, and stays out of your way.

<p align="center">
  <img src="docs/images/main.png" alt="blood-dm main window showing an active download at 92 MB/s" width="100%">
</p>

## Install

### Windows (x64, AVX2)

1. [Download the setup program](https://github.com/D9theCoder/blood-dm/releases/latest/download/blood-dm-setup-x64.exe) and run it (no admin rights needed).
2. Add the browser extension once: [Chrome / Edge / Brave](docs/install.md#chrome-edge-and-brave) · [Firefox](docs/install.md#firefox)

### Linux (x64, glibc 2.38+, Vulkan)

1. Download `blood-dm-<version>-linux-x64.tar.gz` from the [latest release](https://github.com/D9theCoder/blood-dm/releases/latest) and extract it.
2. Run `./install.sh` without `sudo`, then load the extension from `~/.local/lib/blood-dm/extension`.

Portable builds, SmartScreen info, Linux details, updates and uninstalling: [install guide](docs/install.md).

## Highlights

- **Adaptive scheduler:** starts without an extra round trip, balances connections by measured speed, and scales concurrency per host over isolated `libcurl` (`HTTP/2` & `HTTP/3`).
- **Zero-rebuild disk I/O:** `OVERLAPPED` / `pwrite` writes into pre-sized sparse files — no temp chunks, no 100% rebuild stall.
- **Crash-safe resume:** `bsqlite` checkpoints and HTTP validators; restarts cleanly if the file changed.
- **Native GPU UI (`pkg/ui`):** D3D12 on Windows and Vulkan on Linux with tray, compact browser prompt window, auto-start, single instance, battery-saver pause, and sleep prevention.
- **Browser (MV3):** Chromium and Firefox extension with interception for every file type (including page-made `blob:`/`data:`/`filesystem:` and browser-finished files), page-file discovery, live handoff, and a full Video & Sound format picker.
- **Video:** non-DRM HLS/DASH, recording of live HLS streams, whole playlists, parallel segment fetching, lossless `ffmpeg` remuxing, and one-click setup for `ffmpeg` and `yt-dlp`.
- **Logins and archives:** passwords for sites and the proxy stay in the Windows Credential Manager or the Linux keyring, and ZIP, 7z, RAR and tar files extract with one click.
- **Command line:** `blood-dm-cli` adds, lists, pauses, resumes and removes the downloads of the running app.

<details>
<summary><strong>More screenshots</strong></summary>

<p align="center">
  <img src="docs/images/add-download.png" alt="blood-dm Add download dialog with link, file name, size and destination" width="100%">
</p>

</details>

## Learn more

[Full specification](PRODUCT.md) · [Install guide](docs/install.md) · [Architecture notes](DESIGN.md)

<details>
<summary><strong>Build from source (Windows & Linux)</strong></summary>

### Windows

**Prerequisites:** 64-bit Windows 10/11 (AVX2), Blood `0.0.30`, LLVM/Clang 16+ with `lld-link` and `llvm-dlltool`, Visual Studio C++ x64 Build Tools, Node.js 20+.

```powershell
pwsh -File tools/setup-winsdk.ps1   # once (pinned Windows SDK 10.0.26100.9457)
pwsh -File tools/setup-curl.ps1     # once (pinned curl.se 8.24.0_4 Win64)
pwsh -File tools/setup-inno.ps1     # once, only to package a release (pinned Inno Setup 6.7.4)
. .\tools\env.ps1                   # each session: Blood, LLVM, SDK & libcurl
blood pkg fetch                     # once per fresh clone

python tools/check-guardrails.py
blood check
blood lint
blood lint --dead
blood test                          # add --skip-tag slow to skip the slow build test
node --test "extension/test/*.test.mjs"

pwsh -File tools/install.ps1 -Build
pwsh -File tools/package-release.ps1 -Version v1.1.2
pwsh -File tools/test-installer.ps1 -Setup dist/v1.1.2/blood-dm-setup-x64.exe
```

### Linux (Debian / Ubuntu x64)

`tools/linux/setup.sh` installs Clang 19, system libraries, and SHA-256-pinned `wgpu-native`. Install Blood `0.0.30` via `anomalyco/blood`'s `install.sh`.

```bash
tools/linux/setup.sh                        # once
export BLOOD_CC="$PWD/tools/linux/blood-cc" # each session
blood pkg fetch
. scripts/cloud-config.sh
build                                       # guardrails, extension tests, check, lint, Linux Blood tests
end_to_end                                  # real CLI, browser host and window render check
tools/linux/package.sh v1.1.2               # builds dist/v1.1.2/blood-dm-v1.1.2-linux-x64.tar.gz
python3 tools/linux/test-install.py dist/v1.1.2/blood-dm-v1.1.2-linux-x64.tar.gz
```

</details>

## License

MIT — see [LICENSE](LICENSE). Bundled Inter and OpenMono fonts are under the SIL Open Font License 1.1 — see [Inter-LICENSE.txt](assets/fonts/Inter-LICENSE.txt) and [OpenMono-LICENSE.txt](assets/fonts/OpenMono-LICENSE.txt).
