# Install blood-dm

You need 64-bit Windows 10 or 11 and a CPU with AVX2 support.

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

After an update of the app, choose the reload button of blood-dm on the same page. With a zip, first replace the files in your folder with the new ones.

### Firefox

You need Firefox 121 or later.

1. Open `about:debugging` and choose **This Firefox**.
2. Choose **Load Temporary Add-on** and select `manifest.json` in the folder.

Firefox removes the extension when it closes, so do these steps again after each start.

## Portable version

Download `blood-dm-<version>-windows-x64.zip` from the [latest release](https://github.com/D9theCoder/blood-dm/releases/latest), extract it and start `blood-dm.exe`. Keep the other files beside it. To connect the browsers too, run `powershell -ExecutionPolicy Bypass -File .\install.ps1` in that folder.

## Video tools (`ffmpeg.exe` and `yt-dlp.exe`)

- `ffmpeg.exe` joins video and audio streams into one MP4 or MKV file.
- `yt-dlp.exe` extracts video formats from pages like YouTube.

You can install or update both in one click inside **blood-dm** (from the Add Download dialog when needed, or in **Settings → Videos**). Managed copies are stored in `%LOCALAPPDATA%\blood-dm\tools\`. You can also set custom paths in Settings or place them on `PATH`.

## Update and uninstall

The window hides near the clock when you close it. To update, right-click that icon and choose **Quit**, then run the new setup program. To uninstall, open Windows **Settings**, then **Apps**, and remove blood-dm. Your downloads and `%LOCALAPPDATA%\blood-dm` with your settings stay. Remove the extension in the browser itself.
