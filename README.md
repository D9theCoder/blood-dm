<p align="center">
  <img src="docs/images/banner.png" alt="blood-dm — a fast, native download manager for Windows" width="100%">
</p>

<p align="center">
  <a href="https://github.com/D9theCoder/blood-dm/actions/workflows/ci.yml"><img src="https://github.com/D9theCoder/blood-dm/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/D9theCoder/blood-dm/releases"><img src="https://img.shields.io/github/v/release/D9theCoder/blood-dm" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-crimson.svg" alt="License: MIT"></a>
</p>

A native, D3D12-rendered download manager for Windows 10/11 (x64), written in [Blood](https://github.com/anomalyco/blood). Paste a link or let your browser hand it over: it gets the most from your connection, resumes cleanly after a crash, and stays out of your way.

<p align="center">
  <img src="docs/images/main.png" alt="blood-dm main window showing an active download at 92 MB/s" width="100%">
</p>

## Install

1. [Download the setup program](https://github.com/D9theCoder/blood-dm/releases/latest/download/blood-dm-setup-x64.exe) and run it. It installs for your user account, so no admin rights are needed.
2. Add the browser extension once: [Chrome / Edge / Brave](docs/install.md#chrome-edge-and-brave) · [Firefox](docs/install.md#firefox)

Runs on 64-bit Windows 10/11 with an AVX2-capable CPU. Portable build, SmartScreen info, updates and uninstalling are covered in the [install guide](docs/install.md).

`ffmpeg.exe` and `yt-dlp.exe` are optional and install in one click under **Settings → Videos**.

## Highlights

- **Adaptive scheduler:** starts without an extra round trip, balances connections by measured speed, and scales concurrency per host.
- **Direct NTFS I/O:** `OVERLAPPED` writes into pre-sized sparse files — no temp chunks, no rebuild stall.
- **Crash-safe resume:** `bsqlite` checkpoints and HTTP validators; restarts cleanly if the file changed.
- **Native D3D12 UI:** GPU-accelerated window with tray, auto-start, single instance, battery-saver pause, and sleep prevention.
- **Browser (MV3):** Chromium and Firefox extension with download interception, page-file discovery, live handoff, and video quality picker.
- **Video:** non-DRM HLS/DASH, parallel segment fetching, lossless `ffmpeg` remuxing, and managed `yt-dlp`.

<details>
<summary><strong>More screenshots</strong></summary>

<p align="center">
  <img src="docs/images/add-download.png" alt="blood-dm Add download dialog with link, file name, size and destination" width="100%">
</p>

</details>

## Learn more

[Full specification](PRODUCT.md) · [Install guide](docs/install.md) · [Architecture notes](DESIGN.md)

<details>
<summary><strong>Build from source</strong></summary>

**Prerequisites:** 64-bit Windows 10/11 (AVX2), Blood `0.0.22`, LLVM/Clang 16+ with `lld-link` and `llvm-dlltool`, Visual Studio C++ x64 Build Tools, Node.js 20+.

```powershell
pwsh -File tools/setup-winsdk.ps1   # once (pinned Windows SDK 10.0.26100.9457)
pwsh -File tools/setup-curl.ps1     # once (pinned curl.se 8.24.0_4 Win64)
pwsh -File tools/setup-inno.ps1     # once, only to package a release
. .\tools\env.ps1                   # each session: Blood, LLVM, SDK & libcurl
blood pkg fetch                     # once per fresh clone

blood check
blood lint
blood test                          # add --skip-tag slow to skip the slow build test
node --test "extension/test/*.test.mjs"

pwsh -File tools/install.ps1 -Build
pwsh -File tools/package-release.ps1 -Version v0.1.0
```

</details>

## License

MIT — see [LICENSE](LICENSE). Bundled Inter and OpenMono fonts are under the SIL Open Font License 1.1 — see [Inter-LICENSE.txt](assets/fonts/Inter-LICENSE.txt) and [OpenMono-LICENSE.txt](assets/fonts/OpenMono-LICENSE.txt).
