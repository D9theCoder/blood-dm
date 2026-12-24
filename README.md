# blood-dm

A native Windows 10/11 (x86-64), local-first, high-speed desktop download manager written in Anomaly's [Blood](https://github.com/anomalyco/blood) programming language.

`blood-dm` is designed to surpass Internet Download Manager (IDM) in real-world completion speed while matching its broad website and media capture support—with zero Electron, zero Tauri, and zero local web dashboard.

## Architecture at a Glance

- **Native Desktop App (`pkg/ui` on D3D12 + `bsqlite`):** GPU-accelerated UI, per-worker chunk map, live telemetry, queue controls, and crash-safe resume persistence under `%LOCALAPPDATA%`.
- **Blood-Owned Headless Core Engine:** Pure, deterministically tested Blood scheduler (decoupled from `pkg/ui` with a CLI/TUI harness) featuring zero-extra-RTT start, adaptive EWMA-sized chunk leases with speed-weighted work-stealing, closed-loop adaptive concurrency, explicit connection-isolation vs. HTTP/2-3 multiplexing with multi-IP CDN fan-out, and endgame adaptive tail hedging.
- **Zero-Rebuild Windows NTFS Disk I/O:** Coalesced aligned write buffers with RAM backpressure, sparse pre-sized target files (`FSCTL_SET_SPARSE`, with non-NTFS fallback), positioned `OVERLAPPED` offset writes, and atomic rename on completion—eliminating IDM's 100% file-rebuild stall.
- **Mature HTTPS Transport via FFI:** External HTTP/TLS traffic runs behind a typed Blood service backed by `libcurl` (`curl_multi`) over tightly isolated FFI—never Blood's unaudited pre-alpha `pkg/tls`. Blood's built-in `pkg/http` is used only for localhost (`127.0.0.1`) IPC and local benchmark mocks.
- **Media & Browser Pipeline:** Thin Manifest V3 browser extension with read-only `webRequest` non-DRM media sniffing (minimal toolbar popup/badge), toggleable `downloads` API file interception, authenticated `127.0.0.1` handoff, and silent token refresh; concurrent Blood-orchestrated HLS/DASH segment downloading, lossless remuxing via `ffmpeg.exe`, and optional `yt-dlp.exe` fallback for manually pasted URLs.

See [PRODUCT.md](PRODUCT.md) for the full specification, design tradeoffs, and phased roadmap.

## Windows Prerequisites

- **OS:** 64-bit Windows 10 or 11 (x86-64 with AVX2)
- **Blood Compiler:** `0.0.21+` (`blood.exe` on `PATH`)
- **LLVM:** Clang 16+ and `lld-link.exe` (`winget install LLVM.LLVM`)
- **Visual Studio Build Tools:** C++ desktop workload
- **Windows SDK:** `10.0.26100` or newer. `pkg/ui` in Blood `0.0.21` does not compile against `10.0.19041` (its `d3d12.h` has the old C signature of `ID3D12DescriptorHeap_Get*HandleForHeapStart`). `tools/setup-winsdk.ps1` installs a pinned, hash-checked copy inside the repository without admin rights.
- **Runtime Media Tools (for Phase 4+):** `ffmpeg.exe` (required for HLS/DASH remuxing), `yt-dlp.exe` (optional fallback)
- **Transport Library:** the official `libcurl` build for Windows x64 from curl.se (HTTP/2, HTTP/3). `tools/setup-curl.ps1` installs a pinned, hash-checked copy inside the repository without admin rights.

## Build & Test

```powershell
pwsh -File tools/setup-winsdk.ps1   # once; skip if SDK 10.0.26100+ is your default
pwsh -File tools/setup-curl.ps1     # once
. .\tools\env.ps1                   # each session: puts Blood, LLVM, that SDK and libcurl in the environment

blood check
blood lint
blood test
blood build smoke.ffi.main -o target\smoke-ffi.exe
blood build smoke.ui.main -o target\smoke-ui.exe
.\target\smoke-ui.exe --auto-close 30
```

## Roadmap

0. **Phase 0 — Windows Toolchain Smoke Test:** Verify `pkg/ui` D3D12 window creation and minimal C FFI on Windows x86-64.
1. **Phase 1 — Core Scheduler & Deterministic Simulation:** Pure Blood scheduler, `Tasks.Deterministic` / `MemFs` / `pkg/verify` tests, and local mock HTTP benchmark vs. static chunking and naive 50/50 splitting.
2. **Phase 2 — FFI Transport, NTFS Sparse I/O & `bsqlite`:** `libcurl` (`curl_multi`) wrapper, Win32 sparse offset disk writer (with non-NTFS fallback), and crash-safe persistence.
3. **Phase 3 — Native `pkg/ui` Desktop App & Local IPC:** D3D12 desktop interface, `ui.inbox` background telemetry bridge, and authenticated localhost IPC.
4. **Phase 4 — HLS/DASH & Remuxing Pipeline:** Concurrent segment fetcher, `ffmpeg.exe` lossless remuxing, and optional `yt-dlp.exe` fallback.
5. **Phase 5 — Manifest V3 Browser Extension (Chromium & Firefox):** Read-only `webRequest` media sniffer + minimal toolbar popup/badge, toggleable `downloads` API interception, Chromium + Firefox Native Messaging / authenticated loopback handoff, and silent token refresh.

## Repository Layout (Planned)

```text
.agents/skills/
  blood/                # Project-scoped Blood skill (vendor-agnostic canonical copy)
  update-blood-lang/    # Windows Blood upgrade, migration & skill-sync workflow
.claude/skills/
  blood/                # Claude Code entrypoint (-> .agents/skills/blood)
  update-blood-lang/    # Claude Code entrypoint (-> .agents/skills/update-blood-lang)
smoke/                  # Phase 0 toolchain checks: C FFI (`smoke.ffi`) and a D3D12 window (`smoke.ui`)
tools/                  # Session environment, Windows SDK setup and maintainer scripts
AGENTS.md               # Universal coding-agent guidelines
CLAUDE.md               # Claude Code entrypoint (@AGENTS.md)
PRODUCT.md              # Product specification, architecture & risk mitigations
LICENSE                 # MIT License
```

## Working with Coding Agents

This repository includes project-scoped skills for Blood development and upgrades:
- **Vendor-agnostic (Antigravity, Codex, OpenCode, Cursor, Copilot):** [AGENTS.md](AGENTS.md), [.agents/skills/blood/SKILL.md](.agents/skills/blood/SKILL.md), and [.agents/skills/update-blood-lang/SKILL.md](.agents/skills/update-blood-lang/SKILL.md)
- **Claude Code:** [CLAUDE.md](CLAUDE.md), [.claude/skills/blood/SKILL.md](.claude/skills/blood/SKILL.md), and [.claude/skills/update-blood-lang/SKILL.md](.claude/skills/update-blood-lang/SKILL.md)

To upgrade Blood on Windows and migrate the repo, invoke the `update-blood-lang` skill (or run `pwsh -File tools/sync-blood-skill.ps1` after installing a new Blood release).

## License

MIT — see [LICENSE](LICENSE).
