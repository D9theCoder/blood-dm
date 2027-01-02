# Install blood-dm

You need 64-bit Windows 10 or 11 (x64 with AVX2), or [Linux](#linux).

## Desktop app

1. Download [blood-dm-setup-x64.exe](https://github.com/D9theCoder/blood-dm/releases/latest/download/blood-dm-setup-x64.exe).
2. Run it. It installs for your user only and needs no admin rights.
3. Add the [browser extension](#browser-extension).

The setup program has no code-signing certificate yet, so Windows SmartScreen can show a warning. To check the file, compare the output of `Get-FileHash .\blood-dm-setup-x64.exe` with [SHA256SUMS.txt](https://github.com/D9theCoder/blood-dm/releases/latest/download/SHA256SUMS.txt). Then choose **More info** and **Run anyway**.

## Browser extension

Install the desktop app first. The extension finds it and starts it by itself.

The setup program already puts the extension on your PC, so you do not need a zip:

- Chrome, Edge, Brave: `%LOCALAPPDATA%\Programs\blood-dm\extension\chromium`
- Firefox: `%LOCALAPPDATA%\Programs\blood-dm\extension\firefox`

To use a zip instead, download `blood-dm-extension-chromium-<version>.zip` or `blood-dm-extension-firefox-<version>.zip` from the [latest release](https://github.com/D9theCoder/blood-dm/releases/latest). Extract it to a folder that stays there: the browser loads the extension from it.

### Chrome, Edge and Brave

1. Open `chrome://extensions` (`edge://extensions` in Edge, `brave://extensions` in Brave).
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select the folder with `manifest.json`. You can paste the path from above into the address bar of the window.

After an in-app update of an installed copy, the extension reloads itself once automatically (deferring until any active download handoff finishes) to pick up the updated files from disk. With a zip or custom folder, replace the files in your folder with the new ones and choose the reload button of blood-dm on `chrome://extensions`.

### Firefox

You need Firefox 121 or later.

1. Open `about:debugging` and choose **This Firefox**.
2. Choose **Load Temporary Add-on** and select `manifest.json` in the folder.

Firefox removes the extension when it closes, so do these steps again after each start.

### Browser shortcuts and controls

- **Right-click menu:** Right-click any link, video/audio element, selected text containing links, or page to send it straight to blood-dm (or open the multi-file grabber).
- **Modifier clicks:** Hold `Alt` while clicking a download link to bypass interception once and let the browser handle it; hold `Ctrl+Alt` while clicking a link to force-send it to blood-dm.
- **Keyboard shortcuts:** `Alt+Shift+B` toggles browser download takeover; `Alt+Shift+L` opens the page bulk grabber (customizable in your browser's extension shortcuts settings).
- **Skip file types & per-site rules:** Exclude extensions such as `pdf, ics, csv`, set per-site minimum sizes or overrides, pick the video button corner, and toggle live speed limits directly from the popup.

### Downloads that only the browser can load

blood-dm cannot load some downloads again, such as the answer to a form that you sent or a link that works once. Your browser loads those by itself, so they are no faster and cannot be resumed by blood-dm. When such a file is complete, blood-dm moves it into its own folder and lists it, and the entry in the browser goes away. With "Ask before downloading files from the browser" turned on, a window asks first, and **Leave in Browser** keeps the file where it is. If blood-dm cannot be started or cannot move the file, it also stays in the browser. If your browser asks whether to keep a file that could harm your PC, answer there first.

## Linux

You need an x86-64 PC with glibc 2.38 or newer (Ubuntu 24.04, Debian 13, Fedora 39 or later), a graphics driver with Vulkan, and libcurl 7.85 or newer.

1. Download `blood-dm-<version>-linux-x64.tar.gz` from the [latest release](https://github.com/D9theCoder/blood-dm/releases/latest). To check it, compare the output of `sha256sum` with [SHA256SUMS.txt](https://github.com/D9theCoder/blood-dm/releases/latest/download/SHA256SUMS.txt).
2. Extract it and run `./install.sh` in its folder, without `sudo`. It installs for your user only and names each library that your PC lacks.
3. Start blood-dm from the menu of your desktop, or type `blood-dm`. The command line program is `blood-dm-cli`.
4. Load the extension as [above](#browser-extension), from `~/.local/lib/blood-dm/extension/chromium` or `~/.local/lib/blood-dm/extension/firefox`.

What differs from Windows:

- **Icon near the clock:** GNOME shows none without the extension AppIndicator. blood-dm then quits when you close its window.
- **Download prompt:** it stays on top on X11, on GNOME, and on KDE, Sway, Hyprland and other desktops with Wayland layers. On Wayland layers you click into it once before you type. Elsewhere it is a normal window, and a notification asks too when it opens behind others.
- **Flatpak browsers** cannot start programs on your PC until you allow it. `install.sh` prints the command. The Flatpaks of Zen and Floorp cannot reach blood-dm.
- **Files that only the browser can load** (after a sent form, or from a link that works once) are moved into the folder of blood-dm when they are complete. A Snap or Flatpak browser can keep them where blood-dm cannot read them. Then they stay in the browser.
- **Snap browsers:** Firefox asks you once. Chromium as a Snap cannot reach blood-dm, so use another package.
- **Moving the prompt:** on Wayland layers it has no title bar, so it stays in the middle of the screen.
- **Text on GNOME** can look a little soft when the screen is scaled to 125 % or 150 %, because blood-dm runs through XWayland there.
- **Chinese, Japanese and Korean** cannot be typed, because the window takes no input method. Such text can be pasted, and file names show it.
- **Emoji** in file names show as boxes. The files keep their real names.
- **Screen readers** cannot read the window.
- **Logins** need a keyring, such as GNOME Keyring or KWallet. Without one, blood-dm cannot save them.
- **Archives** other than ordinary ZIP files need the library libarchive (`libarchive13t64` on Debian and Ubuntu, `libarchive` on Fedora).
- **Settings and data** are in `~/.local/share/blood-dm`, and the video tools in its folder `tools`.

Installed copies check for updates automatically (configurable in **Settings → General → Updates**), verify `SHA256SUMS.txt`, and install updates cleanly after blood-dm exits. To update manually, quit blood-dm and run `./install.sh` of the new version. To uninstall, run `~/.local/lib/blood-dm/install.sh --uninstall`. Your downloads and settings stay.

## Portable version

Download `blood-dm-<version>-windows-x64.zip` from the [latest release](https://github.com/D9theCoder/blood-dm/releases/latest), extract it and start `blood-dm.exe`. Keep the other files beside it. To connect the browsers too, run `powershell -ExecutionPolicy Bypass -File .\install.ps1` in that folder. Portable copies open the release page when an update is available instead of overwriting an installed copy.

## Video tools (`ffmpeg.exe` and `yt-dlp.exe`)

- `ffmpeg.exe` joins video and audio streams into one MP4 or MKV file.
- `yt-dlp.exe` extracts video formats from pages like YouTube.

You can install or update both in one click inside **blood-dm** (from the Add Download dialog when needed, or in **Settings → Videos**). Managed copies are stored in `%LOCALAPPDATA%\blood-dm\tools\`. You can also set custom paths in Settings or place them on `PATH`.

### Live streams

blood-dm can record a live stream that comes as an HLS playlist (`.m3u8`), also from pages like YouTube. Add its link as usual. The recording ends when the stream ends, or when you press **Stop recording**. blood-dm then makes one video file of it. When you pause a recording, the parts of the stream in the meantime can be lost. Protected streams and live DASH streams (`.mpd`) cannot be recorded.

## Logins

Some sites ask for a name and a password before they send a file. Save them in **Settings → Network**, one login for each site, and one for your proxy if it needs it. Windows keeps them in its Credential Manager, and Linux in the keyring of your desktop. blood-dm sends a login only to its own site. This works for sites that ask with a small window of the browser (HTTP Basic). For sites with a login page, sign in with your browser and start the download there.

## Command line

`blood-dm-cli` is in the folder of blood-dm. These commands control the app that runs:

```text
blood-dm-cli add URL [--name NAME] [--header "Name: value"]
blood-dm-cli list [--json]
blood-dm-cli pause ID|all
blood-dm-cli resume ID|all
blood-dm-cli finish ID                    stop the recording of a live stream
blood-dm-cli remove ID [--delete-file]
```

`list` shows the number (ID) of each download. `add` starts blood-dm when it does not run. Without `--delete-file`, the file of a complete download stays. `blood-dm-cli URL` downloads in the terminal without the app.

## Update and uninstall

By default, installed copies check GitHub Releases automatically in the background (configurable in **Settings → General → Updates**), verify the installer's SHA-256 against `SHA256SUMS.txt`, and offer a one-click **Install & restart** / header **Update** button. When installing an update, blood-dm finishes saving, releases its single-instance lock, runs the setup silently in place, and relaunches; the unpacked browser extension reloads once automatically.

To update manually, right-click the tray icon and choose **Quit**, then run the new setup program. To uninstall, open Windows **Settings**, then **Apps**, and remove blood-dm. Your downloads and `%LOCALAPPDATA%\blood-dm` with your settings stay. Remove the extension in the browser itself.
