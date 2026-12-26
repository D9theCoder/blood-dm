# Product Specification: `blood-dm`

## 1. Vision & Goals

Build a native Windows 10/11 and Linux (x86-64), local-first, high-speed desktop download manager in Anomaly's **Blood** programming language designed to **surpass Internet Download Manager (IDM)** in real-world completion speed while matching its broad website and media capture support. It is a **general download manager first**: archives, programs, documents, disk images and any other file get the same care as videos.

### Ownership Boundary
- **Windows-first, Blood owns the application:** Build the entire native desktop app—D3D12 GPU-accelerated UI (`pkg/ui` + `pkg/motion` + `pkg/ui/inbox`), download scheduler, work-stealing engine, disk I/O orchestration, HLS/DASH orchestration, and `bsqlite` persistence—directly in Blood. No Electron, no Tauri, and no local web dashboard.
- **Mature HTTPS transport via FFI:** Do **not** use Blood's unaudited pre-alpha `pkg/tls` for external HTTPS traffic. Abstract external HTTP/TLS transfers behind a typed Blood service/effect interface (`needs` / `provide`) and back the live implementation with a mature C networking library over Blood FFI—using `libcurl` (`curl_multi` with HTTP/2, HTTP/3, and mature audited C TLS: official SHA-256-pinned `curl.se` Windows x64 build with LibreSSL + Windows native CA store by default, keeping the C shim TLS-backend-agnostic so BoringSSL or Schannel can be swapped cleanly via `tools/setup-curl.ps1`).
- **Localhost-only `pkg/http`:** Use Blood's built-in `pkg/http` strictly for the local `127.0.0.1` IPC endpoint (browser extension handoff) and local deterministic benchmark mocks.

---

## 2. Core Components

### 2.1 Native Windows Desktop App (`pkg/ui` on D3D12 + `bsqlite`) & Headless Core
- **Decoupled headless core:** Keep `engine`, `transport`, `disk`, `store`, `ipc`, and `media` strictly independent of `pkg/ui`, with a lightweight CLI (and optional `pkg/tui`) harness so engine work, benchmarks, and real downloads remain unblocked even if Windows `pkg/ui` hits a pre-alpha compiler issue.
- Built with Blood's first-party `pkg/ui` (D3D12 + DirectWrite), `pkg/motion`, `pkg/ui/desktop` (native Windows file dialogs/links), and `pkg/ui/inbox` (non-blocking background-to-UI state updates).
- UI surfaces:
  - Active downloads list with per-worker chunk/segment progress map.
  - Live speed telemetry and aggregate/per-worker throughput graphs.
  - Queue controls: pause, resume, priority, global and per-download bandwidth caps (leveraging `pkg/ratelimit` where appropriate).
  - Download history, search/filter, optional post-download SHA-256 verification (via Windows CNG `BCrypt` or OpenSSL, checking HTTP `Repr-Digest` or user-supplied hash), and settings (default target directory, concurrency bounds, proxy/headers, external tool paths).
  - **Category sidebar & live search:** A collapsible sidebar beside the list counts and filters by status (`All`, `Active`, `Queued`, `Completed`, `Failed`) and by file type (`Videos`, `Music`, `Archives`, `Programs`, `Documents`). Both filters work together with a live search over file names and URLs. The sidebar is hidden while the list is empty, and closed by default in narrow windows.
  - **Toolbar quick actions:** Compact buttons for **Pause all**, **Resume all**, and **Clear completed** (removes list entries, never files), plus a 1-click **Speed limit** pill that shows the active cap when on, is dimmed when off, and remembers the configured cap.
  - **Batch add:** A dialog takes many links at once (one per line, blank and `#` lines ignored, duplicates removed) and expands one numeric range per link, such as `https://example.com/ep_[01..12].mp4`. It shows the links it found before anything starts, and one batch has at most 200 links.
  - **Tabbed settings:** Settings are grouped into **General**, **Files & folders**, **Queue & speed**, **Network & browser**, and **Video & tools**: a rail on the left, or pills on top in narrow windows.
  - **Queue size:** At most `max_concurrent` downloads run at the same time (1–16, default 3). The others stay `Queued` and start by themselves as places become free.
  - **Optional auto-sort:** When on, new downloads for the default folder go into the subfolders `Videos`, `Music`, `Compressed`, `Programs`, and `Documents`. A folder that the user chooses for a download is used as it is, and existing files are never moved.
  - **Completion notification:** A Windows notification with its sound when a download completes (on by default, can be turned off).
  - **Selectable & copyable diagnostics and details:** Render error messages, Add-dialog warnings/status text, download URLs, and save paths with drag-selectable read-only text (supporting mouse drag selection, `Ctrl+A`, and `Ctrl+C` via a custom multi-line selectable text component) alongside a 1-click **Copy** button backed by the native Windows clipboard so users can copy any error or link effortlessly.
- Windows desktop ergonomics:
  - **System tray (close-to-tray):** Closing the main window hides `blood-dm` to the Windows notification area (system tray) by default (configurable via Settings: "Hide to system tray when closing"). Left-clicking or double-clicking the tray icon restores and focuses the window; right-clicking opens a native menu (**Open blood-dm**, **Quit**). Re-add the icon automatically on `TaskbarCreated`, keep active downloads running while hidden with zero UI draw/GPU overhead, restore the window when a second instance without a link starts, and remove the icon cleanly on real exit.
  - **Auto startup with Windows:** Provide a Settings toggle ("Start blood-dm when Windows starts") backed by per-user `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (no admin rights), launching `"<blood-dm.exe>" --tray` hidden in the system tray. Clean up the `Run` entry on uninstall (`tools/install.ps1 -Uninstall` and `installer/blood-dm.iss`).
  - **App version numbering:** Maintain a single canonical semantic version (e.g. `0.7.0`) visible in the desktop app (Settings page and tray tooltip), extension popup, and CLI (`--version`), kept in sync across manifests and release packaging.
  - **Prevent sleep cleanly (Modern Standby safe):** Use a handle-based Win32 power request (`PowerCreateRequest` + `PowerSetRequest(PowerRequestSystemRequired)` / `PowerClearRequest` with a descriptive reason string visible in `powercfg /requests`) instead of thread-affine `SetThreadExecutionState`. Handle `WM_POWERBROADCAST` (`PBT_APMSUSPEND`) by flushing dirty write buffers and committing `bsqlite` checkpoints within Windows' 2-second suspend grace window, and provide an optional battery-power setting (allow sleep / pause on battery for Modern Standby laptops).
  - **Single-instance handoff:** Guard the desktop app with a Windows named mutex (`Local\blood-dm-instance`) so Native Messaging launches or duplicate invocations focus and forward requests to the running instance (restoring it from the tray if hidden) rather than spawning duplicate windows. A forwarded link opens the prompt window and leaves the main one alone.
  - **Prompt window:** What something outside the app asks has its own small window, like in IDM: the confirmation of a browser download, and **Add download** for a link or a page from the extension or from another program start.
    - It opens over all other windows, in the middle of the screen with the pointer, and its first field has the keyboard. The main window stays as it is: in the tray, minimized or behind the browser. An app that starts for such a question stays in the tray, and shows its main window only when Windows has no place for the icon.
    - It is as high as its content and stays on the screen when it grows. On a low screen the content scrolls and the buttons stay in view.
    - `Enter` starts the download. `Esc`, **Cancel** and the cross of the window cancel. Several questions come one after the other in the same window, and one that the browser takes back closes by itself.
    - Dialogs that the user opens in the app stay in the main window. There is one form for new downloads: while the prompt has it, an open **Add download** dialog of the main window waits and comes back with everything that the user typed.
- Persistence:
  - Store download metadata, ETag/Last-Modified validators, completed byte ranges, and crash-safe resume state in `bsqlite` (`pkg/sql` + `pkg/bsqlite`) under `%LOCALAPPDATA%\blood-dm\`.
  - Default download destination: the user's Windows Downloads folder (resolved via Win32 Known Folder API, with fallback to `%USERPROFILE%\Downloads`).

### 2.2 Browser Integration (Manifest V3 Extension — Chromium & Firefox)
- **IDM-Style Multi-Signal Media Recognition (Non-DRM):** Combines three signals to catch videos reliably across modern players (including YouTube SABR/UMP, HTML5 embeds, multi-video feeds/albums, HLS `.m3u8`, and DASH `.mpd`):
  1. **Read-only `webRequest` & opaque manifest sniffing:** Detects playlists (`.m3u8`, `.mpd`, trailing-slash paths like `/video.mp4/` or `/index.m3u8/`, query-param signals like `format=m3u8`/`type=hls`, plus lightweight read-only sniffing of extensionless `#EXTM3U`/`<MPD` responses when CSP allows), progressive media (including `application/octet-stream` matched by URL extension OR `Content-Disposition` filename, and unknown-length streams), and YouTube SABR/UMP (`POST /videoplayback`, `application/vnd.yt-ump`, `/youtubei/v1/player`) without discarding active streams on SPA navigation.
  2. **Content-script DOM, metadata & page awareness:** Auto-injects into already-open tabs on install/reload and detects active `<video>`/`<audio>`/`<source>` elements (including `preload="none"` videos with HTTP(S) sources even before playback, `data-src`/`data-hls`/`data-video-src`/`data-file` lazy attributes, cached embeds, and cross-origin iframes), passive page metadata (`og:video`, `twitter:player:stream`, JSON-LD `VideoObject.contentUrl`), plus known video watch pages and timeline posts. On multi-video pages, tracks the **hovered or playing** video and puts that video's stream first in a compact, non-intrusive Shadow DOM **IDM-style floating icon button** (~30×30px dark `#141112` rounded square with `#3A2E32` border and inline SVG crimson `#C81E3A` blood drop + white downward download arrow and bar, subdued opacity at rest and full opacity on hover, with dismiss `×` revealed on hover or inside the menu). Clicking the icon opens an **IDM-style inline quality popup menu** that probes formats over authenticated `127.0.0.1` IPC (`POST /v1/probe`) and lists concrete qualities (resolution, format, estimated size, audio-only) directly inside the browser; clicking a quality starts downloading immediately to the default Downloads folder without pulling focus to the desktop app (plus a small **"Choose folder in blood-dm…"** action when custom placement is wanted). When no direct stream is found yet on any web page, the extension popup offers a 1-click **"Check this page in blood-dm"** fallback that forwards the tab URL plus live `Referer`, `User-Agent`, and short-lived cookies to `blood-dm`'s 4-tier resolver (`webpage` + `yt-dlp`).
  3. **Two-way synced Browser Integration settings (App ↔ Extension):** Both the desktop app (**Settings → Browser integration**) and the extension popup expose and sync over authenticated `127.0.0.1` IPC: **"Use blood-dm as default browser downloader"** (download takeover), **"Show download button on videos"** (**ON by default**), minimum file size threshold, and per-site exclusion / hidden lists.
- **Files on a page:** The extension popup lists every downloadable file of the page, not only videos: links with a `download` attribute or a known file ending (content script), responses with `Content-Disposition: attachment` or a file type (`webRequest`), and the links that `webpage.scan` finds (`files` in the answer of `POST /v1/probe`). Each one has a type badge (`ZIP`, `EXE`, `PDF`, ...) and a 1-click download. A page without a video is no error: the words are neutral, and only a real failure is shown as one.
- **Download Interception (IDM-style, without a Save As race):** Takes browser file downloads over behind a toggleable switch.
  - **Chromium:** `downloads.onDeterminingFilename` runs before the browser opens Save As. The extension holds the name, pauses the transfer and hands the download to the app (`POST /v1/handoffs`). When the app has it, the browser cancels its own item. Else the item goes on with the response that is still open, so one-time links and `POST` results are never lost.
  - **Firefox:** a blocking `webRequest.onHeadersReceived` listener (`webRequestBlocking`, only in the Firefox manifest) holds the response in the same way, before the file picker. It holds every type that Firefox does not show in the tab.
  - **Never a web page instead of the file:** the app looks at the link first (the first address, then the final address after all redirects, each with the headers that the browser sent there). A web page, a refusal or another size than the browser saw gives the download back to the browser, and the app opens no window. A download that gets `text/html` instead of its file fails with clear words and saves nothing. One that has a part of the file already keeps it and asks for a fresh link.
  - **Confirmation window:** a small window of its own shows the file type, name, size, address and folder, with **Start Download**, **Download Later** and **Cancel** (see *Prompt window* in 2.1). The setting **"Ask before downloading files from the browser"** (on by default) turns it off, and downloads then start at once.
  - **Every kind of file:** the type and the ending of a file decide nothing. Settings, scripts, source code, files without an ending, HTML files that a site gives as a download and files of a server on the same PC all go to the app. When the browser changes a name because the server calls the file plain text (`a.ini` becomes `a.txt`), the app gets the name from the address.
  - **Files that a page makes itself** (`blob:`, `data:`, `filesystem:`) have no address that the app could load. The extension reads them in the page and gives the app their bytes in parts of at most 1 MiB (`PUT /v1/handoffs/{id}/content/{at}`), up to 1 GiB. A small script keeps such a file for 20 seconds, because most pages take its address away right after the click. Until the user has decided, the app keeps the file in `%LOCALAPPDATA%\blood-dm\incoming`.
  - **Small files in Firefox:** Firefox reports a link with `download` only after the start, and then a small file is often complete. The app gets it all the same, and the copy of Firefox goes away only after that.
  - **What stays in the browser:** the answer to a sent form (`POST`), unless the form leads to an address of its own. Links that work only once or that the server refuses to the app. Files that a worker of the site makes under an address that the server does not have. Files whose size changes with each request. Downloads that another extension starts, extensions that the browser installs, and a web page that somebody saves from its tab. The size limit and the sites in the settings also count for files that a page makes.
- **Live Browser Session Handoff:** When sending a detected video page (such as YouTube or a logged-in non-DRM site) from the extension to `blood-dm`, forward the page URL, title, and live tab headers (`Cookie`, `Referer`, `User-Agent`) over the authenticated `127.0.0.1` IPC so `blood-dm` resolves qualities using the active browser session.
- **Cross-browser support:** Support both Chromium browsers (Chrome, Edge, Brave, Vivaldi, Opera) and Gecko/Firefox browsers (Firefox, Zen, LibreWolf, Floorp) from one shared `extension/src/` codebase (using a Firefox MV3 manifest with `background.scripts` + `browser_specific_settings.gecko.id`, feature-detecting Chromium's `extraHeaders` in `webRequest`, and registering both Chromium and Mozilla Native Messaging host manifests).
- **Silent Token Refresh:** Re-reads active stream URLs/headers from the originating tab when signed URLs expire mid-transfer.

### 2.3 Smart URL Resolver, Stream Pipeline & Managed Tools
- **4-Tier Smart "Add Download" Resolver:** Pasting or handing off any HTTP/HTTPS URL resolves cleanly without stubborn false `"This is a web page, not a file"` dead ends:
  1. **Tier 1 — Direct file or manifest:** Immediate zero-extra-RTT start for direct files and `.m3u8`/`.mpd` playlists.
  2. **Tier 2 — Native pure-Blood HTML & share-link scanner (`webpage/`):** Inspects a bounded HTML prefix in safe Blood for `<video>`/`<audio>`/`<source>` (including `data-src`/`data-hls`/`data-video-src`/`data-file` and lazy `iframe[data-src]`), OpenGraph/Twitter video meta tags, JSON-LD `VideoObject`, embedded `.m3u8`/`.mpd` URLs (case-insensitive and tolerant of trailing slashes like `/video.mp4/`), escaped player config URLs (`https:\/\/...m3u8`/`.mpd`/`.mp4` in `<script>` blocks), direct-download link rewrites (`<meta http-equiv="refresh">`, share-link transforms), and downloadable links on the page—working with zero external binaries.
  3. **Tier 3 — Managed `yt-dlp.exe` + live cookie handoff (`extract/`):** Resolves multi-resolution video+audio+subtitle formats for rich video sites (YouTube, Vimeo, TikTok, etc.). When live cookies are supplied by the extension, write them to a short-lived user-private Netscape cookie file for the single `yt-dlp` lookup and delete it immediately afterward (never persisted to `bsqlite` or logged). Surface actionable errors (e.g., missing/outdated `yt-dlp`) instead of collapsing failures into a generic webpage warning.
  4. **Tier 4 — Smart plain-webpage fallback:** Never silently download raw HTML on Enter/Add. Present discovered media/file links on the page when found, or an explicit "Download HTML page anyway" choice.
- **Segmented streaming formats:** Supports HLS (`.m3u8`), DASH (`.mpd`), and split audio/video streams using concurrent segment downloads orchestrated by Blood.
  - Handle modern HLS/DASH features: fMP4 initialization segments (`#EXT-X-MAP`), byte-range segments (`#EXT-X-BYTERANGE`), and master/manifest variant selection (resolution, bitrate, codec, and separate audio/subtitle tracks surfaced in the UI before download).
  - Clearly separate non-DRM transport encryption (unencrypted streams and standard HLS `AES-128` when the key URI is openly served to the browser) from out-of-scope DRM (`Widevine`, `PlayReady`, `FairPlay`, `SAMPLE-AES` DRM).
  - A piece whose place in the part file is known in advance (a piece of a one-file track, or a byte-range segment without encryption) goes straight there, and the file is sparse. Only other segments wait in memory for an earlier one, up to 64 MiB.
  - When no new work can start, a second request races a segment that is later than the p95 of those before it, for the missing rest if its place is known. These requests take at most 5 % of the bytes plus 4 MiB.
- **Managed `yt-dlp.exe` & `ffmpeg.exe` (`kit/`):** Lossless remuxing via `ffmpeg.exe` and page extraction via `yt-dlp.exe`. Resolve tools in order: explicit Settings path → `%LOCALAPPDATA%\blood-dm\tools\` → beside app binary → `PATH`. Provide 1-click **Install / Update** actions (in Settings and inline in the Add dialog when needed) that fetch official verified builds over `blood-dm`'s `libcurl` transport (never `pkg/tls`) and install atomically into `%LOCALAPPDATA%\blood-dm\tools\`.

### 2.4 The Same App on Linux
The core, the window and the extension are the same. `main` of `app`, `cli` and `host` picks the layers of the system that it is built for, and these packages stand in for Win32:

| What | Linux |
|---|---|
| Window | `pkg/ui` on Vulkan (wgpu-native), over Wayland or X11. On a desktop that draws no title bars for Wayland windows, such as GNOME, it uses X11 when that is there. |
| Disk (`disk/linux`) | Sparse files with `pwrite`, `fdatasync` before each checkpoint, and `renameat2` that never replaces a file. exFAT and FAT work without sparse files. |
| Transport | `libcurl` of the system, 7.85 or newer. HTTP/3 only where it has it. |
| Sleep (`power`) | A lock of `logind`, and a delay before a suspend for the checkpoint. The battery comes from `/sys/class/power_supply`. |
| Token (`ipc/linux`) | A file that only the user can read, in `~/.local/share/blood-dm/`. |
| System (`system/linux`) | A lock file and a socket for the single instance, `libcrypto` for hashes, `user.xdg.origin.url` in place of the Mark of the Web, an entry in `~/.config/autostart`. |
| Desktop (`system/linux/desktop`) | StatusNotifierItem for the icon near the clock, the notifications and portals of freedesktop.org, `xdg-open`. |
| Prompt window | A Wayland layer above all windows (KDE, Sway, Hyprland), or a window that stays above on X11. Elsewhere a normal window, with a notification that has the buttons **Start download** and **Open** when it opens behind others. |
| Tools (`kit/`) | `yt-dlp_linux` and a static `ffmpeg`, both checked by their SHA-256. |
| Browsers | Manifests in the folders of each browser, from `tools/linux/register-browsers.sh`. |
| Install | `blood-dm-<version>-linux-x64.tar.gz` with `install.sh`, for the user only and without root. |

---

## 3. Core Download Engine Algorithm (Beyond IDM)

All scheduling, math, and state transitions live in pure, deterministically testable Blood code. The FFI transport layer is invoked only for byte-range I/O.

### 3.1 Zero-Extra-RTT Start, Manual Redirect Resolution & Integrity Validation
Avoid wasting a round trip on a separate `HEAD` request before transferring, and avoid letting Workers `1..N` hammer the origin server or break one-time redirect tokens:
- **Manual redirect resolution on Worker 0:** Disable automatic redirect following (`CURLOPT_FOLLOWLOCATION = 0`) and resolve redirects manually on Worker 0 (inspecting `CURLINFO_REDIRECT_URL`, bounded to a max hop cap such as 10). On any origin change (scheme/host/port), strip `Cookie`, `Authorization`, and custom auth headers (`X-API-Key`, `X-Auth-Token`, etc.). Pin Workers `1..N` directly to the resolved final CDN URL (with destination-scoped headers only), while preserving the original URL and originating tab in `bsqlite` so mid-transfer `403`/`410` expiry can re-resolve or trigger silent token refresh.
- **Open-ended start on Worker 0:** Start Worker 0 immediately with `GET` + `Range: bytes=0-` and `Accept-Encoding: identity` (always disable transparent HTTP compression on range/binary downloads so compressed transfer lengths never corrupt byte offsets; allow compression only on text manifests like `.m3u8`/`.mpd`).
- Inspect Worker 0's response headers for `Content-Length`, `Content-Range`, `Accept-Ranges: bytes`, `Content-Disposition` filename, and strong validators (`ETag`, `Last-Modified`).
- **Small-file fast path:** If the file is below the multi-connection threshold (e.g., `< 2 MiB`) or Worker 0 is projected to finish faster than spinning up additional handshakes, let Worker 0 complete the entire transfer in a single RTT.
- **No-range / chunked fallback:** If the server returns `200 OK` without range support or omits `Content-Length`, continue on Worker 0 cleanly as a single-stream sequential download without work-stealing.
- **Smart Website Rejection Recovery (site-agnostic, strictly non-DRM, no CAPTCHA bypass):**
  1. **Browser-like default headers:** When a manually pasted download has no browser `User-Agent` / `Accept` / `Accept-Language`, supply clean standard desktop browser defaults (preserving real browser headers whenever the link came from the extension).
  2. **Range rejection fallback:** If Worker 0 gets `400`, `403`, `416`, or `501` on its initial `Range: bytes=0-` before any bytes arrive, retry once cleanly as a plain single-stream `GET` without `Range`.
  3. **Hotlink `Referer` recovery:** If a request with no `Referer` gets `403`, retry once with the link's own origin (`<scheme>://<host>/`)—or `page_url` if known—as `Referer` (keeping cross-origin credential stripping intact).
  4. **HTTP/2 → HTTP/1.1 fallback:** If a fresh connection fails with an HTTP/2 or HTTP/3 protocol/stream error, or closes before the answer, retry that host once over HTTP/1.1. When HTTP/1.1 gives an answer, remember it for the session.
  5. **Single-connection fallback for strict hosts:** If Worker 0 succeeds (`200`/`206`) and extra workers get refused (`403`/`429`/`503`), clamp that host to 1 worker instead of failing the transfer.
  6. **1-click "Open in browser" handoff:** If a site still refuses (`401`/`403`) or serves an HTML login/human-check page, surface an actionable **"Open in browser"** button in the Add dialog and failed row so the user can open the page normally and let the browser extension forward the approved session.
- **Validator enforcement:** Attach `If-Range` (or verify `ETag`/`Last-Modified`) on every work-steal, resume, and token refresh. If the server returns `200 OK` (resource changed) instead of `206 Partial Content`, abort existing ranges and restart cleanly rather than corrupting the output file.

### 3.2 Adaptive EWMA Leases & Speed-Weighted Work-Stealing (Upgrading IDM's 50/50 Split)
- Avoid static chunking and blind 50/50 halving.
- **Uninterrupted Worker 0 frontier + backward/ahead leasing:** Because Worker 0 starts with an open-ended `Range: bytes=0-`, let Worker 0 stream forward continuously from byte `0` while Workers `1..N` claim bounded adaptive leases working **backward from EOF** (or well ahead of Worker 0's projected frontier). Worker 0 then runs uninterrupted at full congestion window and terminates only once when it meets the first already-claimed byte offset.
- **Dual-timescale EWMA & slow-start protection:** Track each worker (and each CDN edge IP) with both a fast EWMA (stall/degradation detection) and a slow EWMA (stable split ratios). Warm-start new workers from their edge IP's EWMA (or active median) and exempt workers during TCP/TLS slow-start (e.g., first 256 KiB or 500 ms) so healthy ramping connections are never misclassified as slow.
- **Adaptive chunk leases (preserving HTTP/1.1 keep-alive):** Issue Workers `1..N` bounded chunk leases sized to ~2–4 seconds of each worker's current EWMA throughput (clamped to e.g. `1 MiB–32 MiB`, aligned to `64 KiB`). Fast workers naturally pull large leases and reuse warm keep-alive sockets with zero teardown; slow workers hold small leases naturally.
- **Mid-lease speed-weighted stealing:** When the unleased region is exhausted (or a worker stalls badly mid-lease), select the active worker with the longest projected remaining time and split its remaining range proportionally to both workers' slow-EWMA speeds so both finish together, subject to a minimum split size threshold (e.g., `256 KiB–1 MiB`) and `64 KiB` alignment. On HTTP/2 and HTTP/3, cancel only the truncated stream (`RST_STREAM` / `STOP_SENDING`); on HTTP/1.1, close only when the slow worker hits the stolen boundary or stalls out.

### 3.3 Adaptive Concurrency Control (Replacing Static Thread Caps)
- Run a closed-loop concurrency controller instead of fixed 8/16/32 connection limits.
- Start conservatively (8 workers for large files) and periodically probe `+1` / `-1` worker counts over short measurement windows.
- When the first answer took 160 ms or more, start with 16 workers: far from the server, every later doubling costs a whole handshake. A host that refused connections before keeps its remembered count.
- Scale up only when aggregate throughput improves beyond a minimum hysteresis threshold.
- Remember per host name, for seven days, which worker count worked and whether the host refused more. The next download from it starts there. Keep only the name, never a path, a query, a cookie or a token.
- Back off immediately on HTTP `429` / `503` (respecting `Retry-After`), `GOAWAY`, connection resets, or rising tail latency (leveraging `pkg/schedule` jittered backoff patterns).

### 3.4 Zero-Rebuild Windows NTFS Disk I/O & Write Coalescing (Eliminating IDM's Merge Stall)
- Write each worker's chunks directly to their exact byte offsets in a single target file—no temporary per-chunk files and no 100% "Rebuilding file..." stall.
- **Coalesced write buffers & RAM backpressure:** Buffer `512 KiB–2 MiB` per worker (`64 KiB`-aligned) before flushing contiguous runs in large `WriteFile` (`OVERLAPPED`) calls, avoiding thousands of tiny 16 KiB random disk writes across HDDs/SSDs. Enforce a global in-flight RAM cap (e.g., `32–64 MiB`): when a worker's buffer or global RAM crosses the high-watermark, pause receiving by returning `CURL_WRITEFUNC_PAUSE` directly from the C write callback without partially consuming that chunk (avoiding direct `curl_easy_pause(CURLPAUSE_RECV)` writer-flag bugs), and unpause via `curl_easy_pause(easy, CURLPAUSE_CONT)` below the low-watermark. Prefer dedicated sockets for bulk transfers so pausing halts reads at the TCP window rather than accumulating hidden per-stream heap buffers inside `libcurl`'s multiplexed H2/H3 layers.
- On Windows NTFS:
  - Create the active file with a temporary extension (e.g., `.bloodpart`) to avoid Windows Defender scanning half-written executables mid-transfer.
  - Mark the file sparse (`FSCTL_SET_SPARSE` via `DeviceIoControl`, requiring no admin privileges) before setting its logical size (`SetFilePointerEx` + `SetEndOfFile`), avoiding NTFS synchronous zero-fill freezes on high-offset writes.
  - Perform positioned offset writes using `OVERLAPPED` (no shared file-pointer contention).
  - Pre-check available volume space via `GetDiskFreeSpaceExW` before starting (sparse files do not reserve clusters upfront) and handle `ERROR_DISK_FULL` by cleanly pausing the download.
  - **Non-NTFS volume fallback:** On exFAT/FAT32 volumes where `FSCTL_SET_SPARSE` returns `ERROR_INVALID_FUNCTION`, fall back cleanly without failing (bounded sequential/buffered offset writing or staged write mode).
- Completion & Safety:
  - Sanitize final filenames against Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`), illegal characters (`<>:"/\|?*`, trailing dots/spaces), and long paths (`\\?\` prefix).
  - Resolve filename collisions atomically (`file (1).ext`).
  - Flush data (`FlushFileBuffers`) before final rename and periodically ahead of `bsqlite` range checkpoints so power loss cannot leave `bsqlite` claiming un-flushed ranges are valid.
  - Support optional Windows Mark-of-the-Web (`Zone.Identifier` ADS) preservation for downloaded files as a user-configurable security setting.

### 3.5 Connection Reuse, Two-Pool Isolation Policy & Multi-IP CDN Fan-Out
- Reuse warm persistent connections across leases and work-steals to avoid repeated TCP/TLS handshakes.
- **Dual-`CURLM` connection-isolation vs. multiplexing policy:** Because `libcurl` configures `CURLMOPT_PIPELINING` per `CURLM` multi handle (and defaults to `CURLPIPE_MULTIPLEX`, collapsing parallel workers onto one TCP socket), the C shim maintains **two `CURLM` handles**:
  1. **Primary dedicated-socket pool (`CURLPIPE_NOTHING`, `CURLMOPT_MAXCONNECTS` sized to active workers):** Gives each worker slot its own TCP/QUIC congestion window across distinct CDN edge IPs while still reusing warm keep-alive connections across leases and pushing backpressure cleanly to the TCP receive window.
  2. **Fallback multiplexed pool (`CURLPIPE_MULTIPLEX` + `CURLOPT_PIPEWAIT`):** Used automatically when a host enforces strict per-IP connection caps (`429`/`503`/`GOAWAY`) or when minimizing socket count is preferred, keeping H2/H3 stream flow-control windows tight to cap internal `libcurl` buffering on pause.
- Body bytes go from `libcurl` straight into the batch of the poll. A transfer gets a ring buffer of its own only when the batch is full or a bandwidth cap holds it.
- Leave `SO_RCVBUF` to Windows: at a round trip of 310 ms, a fixed 1 MiB was 30 % slower than autotuning and 4 MiB no faster.
- Distribute workers across distinct resolved DNS `A`/`AAAA` records (via `CURLOPT_RESOLVE`) when CDNs expose multiple edge IPs, tracking per-IP EWMA throughput and error rates to steer away from degraded edge nodes.

### 3.6 Endgame Mode (Adaptive Hedged Tail Requests)
- In the final 1–2% of a transfer where remaining ranges fall below the split threshold, prevent 99% stalls by racing a duplicate `Range` request on an idle warm connection whenever a straggler exceeds a dynamic latency threshold (e.g., p95 chunk latency).
- Bound speculative traffic with a small token-bucket budget (e.g., 5–10% of transfer bytes).
- Cancel the slower stream immediately once the faster stream delivers the remaining bytes.

---

## 4. Website & Media Capture Mechanics

### 4.1 Browser-Side Sniffing, Floating Overlay & Download Interception (Non-DRM)
- **Multi-signal non-DRM detection:** Combine read-only `webRequest` sniffing (`.m3u8`/`.mpd`, progressive media including extension-matched `octet-stream` and unknown-length streams, YouTube SABR `POST /videoplayback` + `application/vnd.yt-ump` + `/youtubei/v1/player` activity) with a lightweight content script that detects `<video>`/`<audio>`/`<source>` elements and active video watch pages while surviving SPA navigations.
- **Configurable compact IDM-style floating button & inline quality menu:** Show a compact, non-intrusive Shadow DOM Drop-Arrow Cutout icon button near active videos (**enabled by default**, toggleable globally and per-site in extension settings) in addition to the toolbar badge and popup. Clicking the icon opens an IDM-style inline quality menu backed by authenticated `127.0.0.1` IPC (`POST /v1/probe`) that resolves page/playlist formats using the live tab's `Cookie`/`Referer`/`User-Agent` headers (asked in the background while the app runs, as soon as a video is there, so the menu mostly opens with its answer) and starts the chosen quality directly in `blood-dm` without forcing a window switch (with an optional "Choose folder in blood-dm…" action).
- **Download interception:** Hold eligible `http://`/`https://` downloads before the browser asks for a name (`downloads.onDeterminingFilename` in Chromium, blocking `webRequest.onHeadersReceived` in Firefox), hand them off to the Blood desktop app with the `Cookie`, `Referer` and `User-Agent` of each address, and cancel the browser's own item only when the app has verified the link (`GET /v1/handoffs/{id}`). Read `blob:`/`data:`/`filesystem:` files in their page and give the app their bytes. Never take a web page that somebody saves from its tab, and let `POST`-only and one-time downloads go on in the browser.
- **Strictly non-DRM:** Do not attempt to circumvent Widevine, PlayReady, FairPlay, or encrypted media protection.

### 4.2 Local IPC Security & App Auto-Launch
- Because `127.0.0.1` HTTP endpoints are reachable by local processes and vulnerable to browser DNS rebinding / CSRF if unauthenticated, the loopback IPC server must enforce:
  1. Strict `Host` header validation (`127.0.0.1:<port>` / `localhost:<port>`).
  2. Strict `Origin` validation (allowlisted `chrome-extension://` and `moz-extension://` extension origins only, or absent for native host).
  3. Per-install random bearer token stored with user-only ACLs under `%LOCALAPPDATA%\blood-dm\`.
- Pair with minimal **Chromium & Firefox Native Messaging** host manifests/registration (`HKCU\Software\Google\Chrome\NativeMessagingHosts\...`, Edge/Brave equivalents, and `HKCU\Software\Mozilla\NativeMessagingHosts\...` with `allowed_extensions`) so the extension can securely discover the active port/token, register its per-install `moz-extension://<uuid>` origin on Firefox, and auto-launch `blood-dm.exe` when the desktop app is closed.

### 4.3 Silent Token Refresh
- When a signed URL expires mid-transfer (`403` / `410`), the Blood app requests a fresh URL/header tuple from the extension for the originating tab and hot-swaps credentials into the existing byte-range state without losing completed bytes.
- Because Manifest V3 service workers sleep after ~30 seconds of idle and users may close the originating tab, gracefully degrade to an actionable UI prompt ("Re-open source page or paste refreshed link to resume") whenever the originating tab is no longer available.

---

## 5. Key Engineering Constraints & Mitigations

| Risk / Constraint | Mitigation |
|---|---|
| Blood `pkg/ui` D3D12 on Windows `0.0.21+` is experimental (not re-verified in Blood CI since the store rewrite). | **Phase 0 gate + headless core:** Validate a minimal `pkg/ui` D3D12 window and C FFI call first, and keep core packages (`engine`, `transport`, `disk`, `store`, `ipc`, `media`) decoupled from `pkg/ui` with a CLI/TUI harness so engine phases stay unblocked. |
| HTTP/2 multiplexing collapses parallel workers onto one TCP socket by default in `libcurl` (`CURLMOPT_PIPELINING` is per `CURLM` handle). | Run two `CURLM` handles in the C shim: primary `CURLPIPE_NOTHING` (dedicated sockets, `CURLMOPT_MAXCONNECTS` sized to workers) and fallback `CURLPIPE_MULTIPLEX` + `CURLOPT_PIPEWAIT` for connection-capped hosts. |
| Tiny 16 KiB `OVERLAPPED` writes thrash disks; `curl_easy_pause(CURLPAUSE_RECV)` can miss the writer-pause flag; paused H2/H3 streams buffer up to the stream window in `libcurl`'s heap. | Coalesce `512 KiB–2 MiB` aligned write buffers per worker, pause via `CURL_WRITEFUNC_PAUSE` (without partial consumption) + unpause with `CURLPAUSE_CONT`, and prefer dedicated sockets for bulk transfers. |
| Cross-origin redirects can leak `Cookie`/`Authorization`/custom auth headers, hammer origin servers `N` times, or break one-time redirect tokens. | Resolve redirects manually on Worker 0 (`CURLOPT_FOLLOWLOCATION = 0`), strip all auth/cookie headers on origin change, pin Workers `1..N` to the final CDN URL (keeping original URL in `bsqlite` for refresh), and send `Accept-Encoding: identity` on range/binary downloads. |
| `SetThreadExecutionState` is thread-affine and can leak sleep locks across worker threads or drain Modern Standby laptops. | Use handle-based `PowerCreateRequest` / `PowerSetRequest` (`PowerRequestSystemRequired`), flush checkpoints on `PBT_APMSUSPEND` within 2s, and offer an optional battery/Modern Standby pause setting. |
| Windows does not ship `libcurl` development headers/libs, and Schannel does not support HTTP/3 (QUIC). | Use the official SHA-256-pinned `curl.se` Windows x64 build (LibreSSL + HTTP/2 + HTTP/3 + Windows native CA store) via `tools/setup-curl.ps1` behind a thin TLS-agnostic C polling shim (`bdm_curl.c`); BoringSSL can be swapped in later with a single script change if needed. |
| `libcurl` callbacks cannot call Blood services (`needs`) or closures directly. | Keep a tiny C polling shim inside the isolated `transport_curl` package that buffers `curl_multi` output and returns slices to Blood on poll. |
| `bsqlite` checkpoints ahead of OS page-cache flush could misreport completed ranges on power loss. | Flush file buffers before checkpointing completed ranges and record a clean-shutdown marker. |
| Non-NTFS volumes (exFAT/FAT32) reject `FSCTL_SET_SPARSE`. | Detect `ERROR_INVALID_FUNCTION` and fall back to non-sparse writes automatically. |

---

## 6. Phased Delivery Plan

Each phase must compile, pass tests, and be verified on Windows x86-64 before starting the next phase.

- **Phase 0 — Windows Toolchain Smoke Test:** Compile and run a minimal `pkg/ui` D3D12 window and a minimal C FFI call on Windows x86-64.
- **Phase 1 — Core Blood Scheduler & Simulation:** Implement the scheduler, EWMA work-stealing, adaptive concurrency, and endgame hedging in pure Blood. Verify via `std.tasks.Tasks.Deterministic`, `std.sys.MemFs`, and `pkg/verify` property/model tests. Build a local `pkg/http` mock server simulating throttled workers, stragglers, and `429` limits to benchmark against static chunking and naive 50/50 splitting.
- **Phase 2 — FFI Transport, NTFS Sparse I/O & `bsqlite`:** Wire up the isolated `libcurl` (`curl_multi`) transport package, the isolated Win32 NTFS sparse/offset disk I/O package (with non-NTFS fallback), and crash-safe `bsqlite` persistence.
- **Phase 3 — Native `pkg/ui` Desktop App & Loopback IPC:** Build the D3D12 desktop interface (live chunk map, speed graphs, queue controls, settings) using `ui.inbox` for worker-to-UI telemetry, plus the authenticated `127.0.0.1` extension listener.
- **Phase 4 — HLS/DASH & Remuxing Pipeline:** Add concurrent `.m3u8`/`.mpd` segment downloading orchestrated by Blood, lossless remuxing via `ffmpeg.exe`, and optional `yt-dlp.exe` fallback for manually pasted URLs.
- **Phase 5 — Manifest V3 Browser Extension (Chromium & Firefox):** Implement read-only `webRequest` non-DRM media sniffing with minimal toolbar popup/badge, toggleable `downloads` API file interception, Chromium + Firefox manifests & Native Messaging / authenticated `127.0.0.1` handoff, and silent token refresh.
