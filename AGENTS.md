# AGENTS.md — `blood-dm` Engineering Guidelines

These guidelines apply to every coding agent working in this repository.

## 1. Project Context & Grounding

- Read [PRODUCT.md](PRODUCT.md) for the architecture, core download engine algorithm, security constraints, and phased delivery plan.
- Read the project-scoped Blood skill before writing or modifying any `.blood` code:
  - Canonical skill: [.agents/skills/blood/SKILL.md](.agents/skills/blood/SKILL.md)
  - References: [language.md](.agents/skills/blood/references/language.md), [traps.md](.agents/skills/blood/references/traps.md), [errors.md](.agents/skills/blood/references/errors.md)
- Because Blood (`0.x`) on Windows x86-64 is pre-alpha and evolves rapidly, always ground syntax and APIs against the installed compiler before coding:
  - Run `blood --version`
  - Inspect built-in guides: `blood guide std`, `blood guide packages`, `blood guide ffi`, `blood guide ui`, `blood guide effects`, `blood guide concurrency`, `blood guide ownership`, `blood guide traps`
  - Inspect exact signatures inside a project with `blood map --sig` and `blood show --docs`

## 2. Hard Architectural Rules

1. **Windows-first, decoupled pure Blood core:**
   - The native desktop UI (`pkg/ui` on D3D12 + `pkg/motion` + `pkg/ui/inbox`), download scheduler, work-stealing math, adaptive concurrency controller, endgame hedging, HTML/share-link scanning (`webpage`), managed tool orchestration (`kit`), HLS/DASH orchestration, and `bsqlite` persistence live in safe Blood.
   - Keep core packages (`engine`, `transport`, `disk`, `store`, `ipc`, `media`, `webpage`, `kit`) strictly decoupled from `pkg/ui` so they can run and benchmark via a headless CLI/TUI harness independently of UI work.
   - Do **not** introduce Electron, Tauri, WebView2, or a local web UI dashboard.
2. **Never use Blood's `pkg/tls` for external HTTPS:**
   - Blood's `pkg/tls` and `std.crypto` are unaudited pre-alpha. Never route external internet HTTPS downloads through `pkg/tls` or `pkg/http/tls`.
   - External HTTP/HTTPS/HTTP2/HTTP3 transfers must go behind a typed Blood service (`needs` / `provide`) backed by `libcurl` (`curl_multi`) over isolated FFI.
   - Use Blood's `pkg/http` **only** for the local `127.0.0.1` IPC server (browser extension handoff) and local test/benchmark mocks.
3. **Strict FFI and `std.Unsafe` isolation:**
   - Restrict `ffi: Ffi { ... }`, `extern service`, and `std.Unsafe` strictly to small, dedicated platform packages (e.g., `transport.curl`, `disk.win32`, `disk.linux`, `power`, `ipc.win32`, `ipc.linux`, `system.win32`, `system.linux`, `system.linux.desktop`).
   - Entry binary packages (`cli`, desktop `app`) may declare `allow_ffi: true` **only** on `Dep` lines referencing our own isolated platform packages and `ui`/`ui.app` so `main()` can `provide` their layers, while keeping zero `ffi:` blocks, zero `extern service`, and zero `std.Unsafe`. All core logic packages must stay completely without `allow_ffi`.
   - Keep all scheduling, state machines, UI logic, filename sanitization, and persistence in safe Blood with zero `std.Unsafe`.
   - Prefer a small C polling shim (`c_sources`) around `curl_multi` instead of re-entrant Blood `@c_fn` callbacks, using two `CURLM` pools (`CURLPIPE_NOTHING` primary, `CURLPIPE_MULTIPLEX` fallback) and `CURL_WRITEFUNC_PAUSE` for backpressure.
4. **Local IPC, cookie handoff & redirect security:**
   - Never expose an unauthenticated localhost HTTP endpoint. Enforce strict `Host` check, strict `Origin` check, and a per-install random bearer token stored with user-only ACLs under `%LOCALAPPDATA%\blood-dm\`.
   - When the browser extension forwards live cookies for a non-DRM page-video lookup (`yt-dlp`), write them only to a short-lived user-private temp file for that single lookup, delete the temp file immediately when the helper finishes, and never log or persist raw cookies to `bsqlite`.
   - Resolve redirects manually on Worker 0 (`CURLOPT_FOLLOWLOCATION = 0`), strip `Cookie`, `Authorization`, and custom auth headers on cross-origin redirects, pin Workers `1..N` to the final CDN URL, and always send `Accept-Encoding: identity` on range/binary downloads.
5. **Non-DRM capture only:**
   - Browser sniffing and media pipelines are strictly for non-DRM media (unencrypted streams and standard HLS `AES-128` when the key URI is openly served to the browser). Do not implement DRM bypasses or decryption of protected streams (`Widevine`, `PlayReady`, `FairPlay`, `SAMPLE-AES` DRM).

## 3. Blood Development Workflow

- **Inner loop (CPU- & SSD-light):**
  - Prefer `blood test --engine vm` for pure packages (`engine`, `webpage`, `queue`, `ipc`, `film`, headless logic) to skip LLVM codegen and native linking during iteration.
  - Scope native tests to the changed package (`blood test <pkg> --skip-tag slow` or `--failed`) and rely on Blood's verdict cache.
  - Use `--dev` (default `-O0`) for quick local/UI iteration; reserve `--release` (`-O3`) and full-workspace `blood test` for the single finish gate.
  - Avoid running two heavy native LLVM builds simultaneously across parallel worktrees/agents (pair pure/VM or JS/extension work against one native build).
- **Build & cache trimming (SSD hygiene):**
  - Blood keeps the store of each checkout outside it, in `%LOCALAPPDATA%\blood\cache\v1\ws\` (Linux: `~/.cache/blood/v1/ws/`). Keep it trimmed by running `blood cache prune --max-gb 1` after heavy builds/sprints.
  - Do not leave stray `.exe` build outputs in the repo root (build into `target/` with `-o target/...` or remove temporary binaries after local tests), and delete the stores of retired worktrees: the file `origin` in each `v1\ws\<key>\` names its checkout. Removing the worktree does not free them.
- **Finish gate (run once at the end of every task):**
  ```powershell
  blood check
  blood lint
  blood lint --dead
  blood test
  ```
  Plus `blood build` for binary targets (relying on GitHub CI when avoiding duplicate local heavy builds if agreed with the user).
  On Linux, `scripts/cloud-config.sh` has the same as `build`, without the tests that need Windows, and Windows CI runs those. It sets `BLOOD_CC` to `tools/linux/blood-cc`, without which nothing with a window links there (`tools/linux/setup.sh` installs the rest).
- **Deterministic testing first:**
  - Abstract transport, clock, disk I/O, and external processes behind Blood `service` / `layer` definitions (`needs` / `provide`).
  - Test all scheduler algorithms (EWMA work-stealing, adaptive concurrency backoff, `If-Range` / `ETag` mismatch recovery, endgame tail hedging, crash recovery) deterministically using `std.tasks.Tasks.Deterministic`, `std.sys.MemFs`, and `pkg/verify` before testing against live networks.
- **Idiomatic Blood & performance hygiene:**
  - Follow `.agents/skills/blood/SKILL.md` ("Write this" table) and `blood guide naming`.
  - Avoid silent-clone defaults (`v.get_view(i)`, `m.get_view(k)`, `Vec.append_move`, `v.view_of()[a..b]`).
  - Use `pub` for exported items/fields and `priv` for hidden items/fields; never leave new helpers bare.
  - Use `//` and `///` comments only (`/* */` is rejected by Blood).
  - Never put `Clone` in `@derive(...)` or write `impl std.Clone`.
  - Use `std.SecureMap` (not `std.Map`) for untrusted keys (HTTP headers, query parameters, extension payloads).
  - Reuse existing first-party Blood packages (`pkg/ui`, `pkg/ui/inbox`, `pkg/ui/desktop`, `pkg/motion`, `pkg/bsqlite`, `pkg/sql`, `pkg/http`, `pkg/ratelimit`, `pkg/schedule`, `pkg/verify`) instead of reimplementing them.

## 4. Windows & Git Conventions

- **Line endings:** Always use **LF** (`\n`) in `.blood`, `.md`, `.json`, `.c`, `.h`, `.js`, `.ts`, and `.ps1` files (enforced by `.gitattributes`).
- **Windows paths, NTFS & power:** Sanitize filenames against Windows reserved device names, illegal characters, and `\\?\` long paths. Handle non-NTFS volumes (where `FSCTL_SET_SPARSE` returns `ERROR_INVALID_FUNCTION`) gracefully, coalesce aligned write buffers with `CURL_WRITEFUNC_PAUSE` RAM backpressure, prevent system sleep via handle-based `PowerCreateRequest`/`PowerSetRequest` (not thread-affine `SetThreadExecutionState`) with `PBT_APMSUSPEND` checkpoint flushes, and guard desktop app instances with a single-instance named mutex.
- **Phase discipline:** Follow the phased plan in [PRODUCT.md](PRODUCT.md). Verify Phase 0 (`pkg/ui` D3D12 window + minimal C FFI on Windows x86-64) before building higher layers.

## 5. Anti-Paranoia & Engineering Discipline

Avoid both over-paranoid blanket restrictions (that break real-world OS/browser workflows) and self-sabotaging shortcuts:

1. **Targeted checks over blanket deny-lists:**
   - Never blanket-ban a broad OS prefix, file-extension group, symlink, or error code to mitigate one narrow threat (e.g., never block all of `/run/` when `/run/media/` mounts removable drives; never block opening non-executable source scripts like `.py`/`.sh` in Linux editors; never use `lstat` on `XDG_RUNTIME_DIR` when `/var/run/user/...` may be a symlink; never treat HTTP `404` on a redundant cleanup call as proof the app still holds a handoff).
   - Pair every negative security test (what gets refused) with a positive real-world edge test (what still works: `/run/media/`, symlinked `XDG_RUNTIME_DIR` / `Downloads`, non-executable source files, already-refused/404 cleanup).
2. **Hard resource budgets & explicit release in browser scripts:**
   - Every script injected into web pages (especially `world: "MAIN"` on `<all_urls>`) must cap all `Map`s/caches by **both entry count and total bytes**, and explicitly release blobs/buffers on completion or abort rather than relying solely on timers.
   - Cross-world page/extension bridges must handle Firefox Xray (`cloneInto`) and test all supported schemes (`blob:`, `data:`, `filesystem:`).
3. **MV3 wakeup & SQLite retry invariants:**
   - Every Manifest V3 entry point that reads or mutates `storage.session` must `await this.ready` first so worker wakeups never overwrite persisted state.
   - Never persist crash-recovery markers or spin tight retry loops against `bsqlite` before opening the target resource; fail fast on permanent errors and rate-limit transient retries.
4. **C/FFI thread-init & portability rules:**
   - Process environment mutations (`setenv`/`unsetenv`) must run strictly **before** `std.tasks.PoolTasks` or any worker thread spawns.
   - Guard all shared C state (including lazy-start flags) under a mutex, retry `EINTR` on syscalls such as `getrandom`, bound all blocking D-Bus/portal waits with finite timeouts (never `dbus_connection_read_write(..., -1)`), and cast `char` to `unsigned char` for byte-range checks.
5. **Zero silent test-flips or doc/CI drift:**
   - Never weaken, delete, or flip an existing safety test assertion to make a new change pass without an explicit user decision.
   - Never make CI or release gates depend on live external third-party URLs.
   - Keep [PRODUCT.md](PRODUCT.md), [docs/install.md](docs/install.md), and actual code behavior strictly aligned in the same commit.

## 6. Keeping Blood & the Blood Skill Updated

Follow the project-scoped [update-blood-lang](.agents/skills/update-blood-lang/SKILL.md) skill when upgrading the Blood compiler on Windows. It runs the official `install.ps1` installer, reads bundled `UPGRADE.md` / `api-diff.txt` migration notes, refreshes `.agents/skills/blood/` via:

```powershell
pwsh -File tools/sync-blood-skill.ps1
```

and re-runs `blood pkg lock`, `blood check`, `blood lint`, `blood test`, and `blood build`.
