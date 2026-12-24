#Requires -Version 7.0
<#
.SYNOPSIS
    Builds release binaries and packages the setup program, the Windows x64 zip and the browser extensions.
.PARAMETER Version
    Release version tag (e.g. v0.1.0).
.PARAMETER Out
    Output directory for release archives and SHA256SUMS.txt (default: dist).
.PARAMETER SkipBuild
    Reuse the programs that an earlier run left in <Out>/<Version>/blood-dm-<Version>-windows-x64.
.EXAMPLE
    pwsh -File tools\package-release.ps1 -Version v0.1.0
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Version,
    [string]$Out,
    [switch]$SkipBuild
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $Out) { $Out = Join-Path $repoRoot "dist" }
$Out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Out).TrimEnd("\")
$releaseDir = Join-Path $Out $Version
$bundleName = "blood-dm-$Version-windows-x64"
$bundleDir = Join-Path $releaseDir $bundleName

function Get-Id([string]$name) {
    $file = Join-Path $repoRoot "ipc\src\ipc.blood"
    $found = Select-String -LiteralPath $file -Pattern "^pub const ${name}: str = `"([^`"]+)`"$"
    if (-not $found) { throw "'$file' has no $name." }
    $found.Matches[0].Groups[1].Value
}

# Patch PE subsystem from console (3) to Windows GUI (2) so double-clicking blood-dm.exe opens no console window.
function Set-WindowsGuiSubsystem([string]$path) {
    $bytes = [IO.File]::ReadAllBytes($path)
    $peOffset = [BitConverter]::ToInt32($bytes, 0x3c)
    if ([BitConverter]::ToUInt32($bytes, $peOffset) -ne 0x4550) {
        throw "'$path' is not a valid PE executable."
    }
    $subsystemOffset = $peOffset + 0x5c
    $bytes[$subsystemOffset] = 2
    $bytes[$subsystemOffset + 1] = 0
    [IO.File]::WriteAllBytes($path, $bytes)
}

$chromiumId = Get-Id "EXTENSION_ID"
$firefoxId = Get-Id "FIREFOX_ID"

$curlDll = Join-Path $repoRoot "third_party\build\curl\dll\libcurl-x64.dll"
if (-not (Test-Path -LiteralPath $curlDll -PathType Leaf)) {
    throw "Missing '$curlDll'. Run pwsh -File tools\setup-curl.ps1 first."
}

$iscc = Join-Path $repoRoot "third_party\build\inno\ISCC.exe"
if (-not (Test-Path -LiteralPath $iscc -PathType Leaf)) {
    throw "Missing '$iscc'. Run pwsh -File tools\setup-inno.ps1 first."
}
if ($Version -notmatch '^v?(\d+\.\d+\.\d+)(-[0-9A-Za-z.-]+)?$') { throw "'$Version' is not a version such as v0.4.0." }
$number = $Matches[1]
$own = Select-String -LiteralPath (Join-Path $repoRoot "engine\src\version.blood") -Pattern '^pub const VERSION: str = "([^"]+)"$'
if (-not $own) { throw "engine\src\version.blood has no VERSION." }
$own = $own.Matches[0].Groups[1].Value
# CI packs v0.0.<run> to try the setup program, and never publishes it.
if ($number -ne $own -and $number -notlike "0.0.*") {
    throw "The programs say version $own, not $number. Change engine\src\version.blood and both extension manifests first."
}

$appExe = Join-Path $bundleDir "blood-dm.exe"
$cliExe = Join-Path $bundleDir "blood-dm-cli.exe"
$hostExe = Join-Path $bundleDir "blood-dm-host.exe"

New-Item -ItemType Directory -Force -Path $bundleDir | Out-Null
$keep = if ($SkipBuild) { $appExe, $cliExe, $hostExe } else { @() }
foreach ($exe in $keep) {
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw "Missing '$exe'. Run this script once without -SkipBuild." }
}
Get-ChildItem -Force -LiteralPath $bundleDir | Where-Object FullName -NotIn $keep | Remove-Item -Recurse -Force

if (-not $SkipBuild) {
    Push-Location $repoRoot
    try {
        . .\tools\env.ps1
        Write-Host "Building app.main (--release)..."
        blood build app.main --release -o $appExe
        if ($LASTEXITCODE -ne 0) { throw "blood build app.main failed (exit $LASTEXITCODE)." }

        Write-Host "Building cli.main (--release)..."
        blood build cli.main --release -o $cliExe
        if ($LASTEXITCODE -ne 0) { throw "blood build cli.main failed (exit $LASTEXITCODE)." }

        Write-Host "Building host.main (--release)..."
        blood build host.main --release -o $hostExe
        if ($LASTEXITCODE -ne 0) { throw "blood build host.main failed (exit $LASTEXITCODE)." }
    } finally {
        Pop-Location
    }
}

Set-WindowsGuiSubsystem $appExe
Copy-Item -Force -LiteralPath $curlDll -Destination (Join-Path $bundleDir "libcurl-x64.dll")
Copy-Item -Recurse -Force -LiteralPath (Join-Path $repoRoot "assets\fonts") -Destination (Join-Path $bundleDir "fonts")
Copy-Item -Force -LiteralPath (Join-Path $repoRoot "LICENSE") -Destination (Join-Path $bundleDir "LICENSE")

$extOut = Join-Path $bundleDir "extension"
& (Join-Path $PSScriptRoot "extension.ps1") -Out $extOut -Version $Version | Out-Null

# Standalone PowerShell 5.1+ installer that works directly from the unzipped release folder (no repo or compiler needed).
$standaloneInstaller = @"
#Requires -Version 5.1
<#
.SYNOPSIS
    Installs blood-dm $Version for the current user (no admin rights) and registers browser Native Messaging hosts.
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\install.ps1
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall
#>
[CmdletBinding()]
param(
    [switch]`$Uninstall,
    [string]`$Target = (Join-Path `$env:LOCALAPPDATA "Programs\blood-dm"),
    [string]`$RegistryRoot = "HKCU:\Software",
    [string]`$StartMenu = [Environment]::GetFolderPath("Programs")
)

Set-StrictMode -Version Latest
`$ErrorActionPreference = "Stop"

`$hostName = "com.blood_dm.host"
`$chromiumId = "$chromiumId"
`$firefoxId = "$firefoxId"

function Get-FullPath([string]`$path) {
    `$ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath(`$path).TrimEnd("\")
}

`$Source = Get-FullPath `$PSScriptRoot
`$Target = Get-FullPath `$Target
`$StartMenu = Get-FullPath `$StartMenu

`$app = Join-Path `$Target "blood-dm.exe"
`$cli = Join-Path `$Target "blood-dm-cli.exe"
`$hostExe = Join-Path `$Target "blood-dm-host.exe"
`$curl = Join-Path `$Target "libcurl-x64.dll"
`$fonts = Join-Path `$Target "fonts"
# Versions up to 0.6.0 installed this one.
`$oldFont = Join-Path `$fonts "OpenMonoKinky-Regular.ttf"
`$extension = Join-Path `$Target "extension"
`$chromiumManifest = Join-Path `$Target "`$hostName.json"
`$firefoxManifest = Join-Path `$Target "`$hostName.firefox.json"
`$shortcut = Join-Path `$StartMenu "blood-dm.lnk"
`$runKey = "`$RegistryRoot\Microsoft\Windows\CurrentVersion\Run"
`$browsers = [ordered]@{
    "Google\Chrome"               = `$chromiumManifest
    "Microsoft\Edge"              = `$chromiumManifest
    "BraveSoftware\Brave-Browser" = `$chromiumManifest
    "Mozilla"                     = `$firefoxManifest
}

function Get-HostKey([string]`$browser) { "`$RegistryRoot\`$browser\NativeMessagingHosts\`$hostName" }

function Assert-NotRunning {
    foreach (`$process in Get-Process -Name "blood-dm", "blood-dm-host" -ErrorAction SilentlyContinue) {
        if (`$process.Path -eq `$app) { throw "blood-dm is running. Right-click its icon near the clock and choose Quit, then run this script again." }
        if (`$process.Path -eq `$hostExe) { throw "A browser is using blood-dm-host.exe. Close the browser, then run this script again." }
    }
}

function Remove-Extension {
    if (-not (Test-Path -LiteralPath `$extension)) { return }
    if ((Get-Item -Force -LiteralPath `$extension).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "'`$extension' is a link to another folder. Remove the link, then run this script again."
    }
    Remove-Item -Recurse -Force -LiteralPath `$extension
}

function Get-ShortcutTarget {
    (New-Object -ComObject WScript.Shell).CreateShortcut(`$shortcut).TargetPath
}

if (`$Uninstall) {
    Assert-NotRunning
    foreach (`$browser in `$browsers.Keys) {
        `$key = Get-HostKey `$browser
        if ((Test-Path -LiteralPath `$key) -and (Get-Item -LiteralPath `$key).GetValue("") -eq `$browsers[`$browser]) {
            Remove-Item -LiteralPath `$key
        }
    }
    # The switch "Start blood-dm when Windows starts" writes this one. Another copy of blood-dm can own it.
    if ((Test-Path -LiteralPath `$runKey) -and "`$((Get-Item -LiteralPath `$runKey).GetValue("blood-dm"))".StartsWith("``"`$app``"", "OrdinalIgnoreCase")) {
        Remove-ItemProperty -LiteralPath `$runKey -Name "blood-dm"
    }
    if ((Test-Path -LiteralPath `$shortcut) -and (Get-ShortcutTarget) -eq `$app) { Remove-Item -LiteralPath `$shortcut }
    Remove-Extension
    `$fontFiles = @(
        "InterVariable.ttf",
        "Inter-LICENSE.txt",
        "OpenMono-Medium.ttf",
        "OpenMono-Bold.ttf",
        "OpenMono-LICENSE.txt"
    )
    `$removeFiles = @(`$app, `$cli, `$hostExe, `$curl, `$chromiumManifest, `$firefoxManifest) + (`$fontFiles | ForEach-Object { Join-Path `$fonts `$_ }) + `$oldFont
    foreach (`$file in `$removeFiles) {
        if (Test-Path -LiteralPath `$file) { Remove-Item -Force -LiteralPath `$file }
    }
    foreach (`$folder in `$fonts, `$Target) {
        if ((Test-Path -LiteralPath `$folder) -and -not (Get-ChildItem -Force -LiteralPath `$folder)) { Remove-Item -LiteralPath `$folder }
    }
    Write-Host "Removed blood-dm from '`$Target'. Your downloads and settings in %LOCALAPPDATA%\blood-dm are kept."
    return
}

`$required = @(
    "blood-dm.exe",
    "blood-dm-cli.exe",
    "blood-dm-host.exe",
    "libcurl-x64.dll",
    "fonts\InterVariable.ttf",
    "fonts\Inter-LICENSE.txt",
    "fonts\OpenMono-Medium.ttf",
    "fonts\OpenMono-Bold.ttf",
    "fonts\OpenMono-LICENSE.txt"
)
foreach (`$name in `$required) {
    `$src = Join-Path `$Source `$name
    if (-not (Test-Path -LiteralPath `$src -PathType Leaf)) {
        throw "Missing '`$src'. Extract the full release zip before running install.ps1."
    }
}
Assert-NotRunning

function Write-Manifest([string]`$path, [string]`$callers, [string]`$caller) {
    `$manifest = [ordered]@{
        name        = `$hostName
        description = "Connects the browser with blood-dm"
        path        = `$hostExe
        type        = "stdio"
        `$callers   = @(`$caller)
    }
    [IO.File]::WriteAllText(`$path, (ConvertTo-Json `$manifest), (New-Object Text.UTF8Encoding `$false))
}

New-Item -ItemType Directory -Force -Path `$Target, `$fonts, `$StartMenu | Out-Null
foreach (`$name in `$required) {
    Copy-Item -Force -LiteralPath (Join-Path `$Source `$name) -Destination (Join-Path `$Target `$name)
}
if (Test-Path -LiteralPath `$oldFont) { Remove-Item -Force -LiteralPath `$oldFont }

Remove-Extension
Copy-Item -Recurse -Force -LiteralPath (Join-Path `$Source "extension") -Destination `$extension

Write-Manifest `$chromiumManifest "allowed_origins" "chrome-extension://`$chromiumId/"
Write-Manifest `$firefoxManifest "allowed_extensions" `$firefoxId
foreach (`$browser in `$browsers.Keys) { New-Item -Force -Path (Get-HostKey `$browser) -Value `$browsers[`$browser] | Out-Null }

`$link = (New-Object -ComObject WScript.Shell).CreateShortcut(`$shortcut)
`$link.TargetPath = `$app
`$link.WorkingDirectory = `$Target
`$link.Save()

Write-Host "Installed blood-dm $Version in '`$Target'."
Write-Host "Load the extension in each browser you use:"
Write-Host "  Chrome, Edge, Brave: open extensions, enable Developer mode, click 'Load unpacked', pick '`$extension\chromium'."
Write-Host "  Firefox: open about:debugging -> 'This Firefox' -> 'Load Temporary Add-on', pick '`$extension\firefox\manifest.json'."
"@

$readmeRelease = @"
blood-dm $Version (Windows x64)
================================

Quick Start
-----------
1. Portable run:
   Double-click blood-dm.exe (keep libcurl-x64.dll and the folder fonts beside it).

2. Full per-user install + browser integration (Chrome, Edge, Brave, Firefox):
   Run in PowerShell (no admin rights required):
     powershell -ExecutionPolicy Bypass -File .\install.ps1

   Then load the browser extension:
   - Chrome / Edge / Brave: Extensions -> Developer mode -> Load unpacked ->
     %LOCALAPPDATA%\Programs\blood-dm\extension\chromium
   - Firefox: about:debugging -> This Firefox -> Load Temporary Add-on ->
     %LOCALAPPDATA%\Programs\blood-dm\extension\firefox\manifest.json

3. Uninstall (keeps your downloads and settings):
     powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall

Optional Media Tools (on PATH)
------------------------------
- ffmpeg.exe : lossless MP4/MKV remuxing for HLS (.m3u8) and DASH (.mpd) streams
- yt-dlp.exe : optional fallback for URLs pasted manually into blood-dm
"@

$utf8NoBom = New-Object System.Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $bundleDir "install.ps1"), ($standaloneInstaller -replace "`r`n", "`n"), $utf8NoBom)
[IO.File]::WriteAllText((Join-Path $bundleDir "README.txt"), ($readmeRelease -replace "`r`n", "`n"), $utf8NoBom)

$manifests = Join-Path $releaseDir "manifests"
if (Test-Path -LiteralPath $manifests) { Remove-Item -Recurse -Force -LiteralPath $manifests }
New-Item -ItemType Directory -Path $manifests | Out-Null
# On Windows, browsers read `path` relative to the manifest, so these work in any folder.
function Write-HostManifest([string]$name, [string]$callers, [string]$caller) {
    $manifest = [ordered]@{
        name        = "com.blood_dm.host"
        description = "Connects the browser with blood-dm"
        path        = "blood-dm-host.exe"
        type        = "stdio"
        $callers    = @($caller)
    }
    [IO.File]::WriteAllText((Join-Path $manifests $name), (ConvertTo-Json $manifest), $utf8NoBom)
}
Write-HostManifest "com.blood_dm.host.json" "allowed_origins" "chrome-extension://$chromiumId/"
Write-HostManifest "com.blood_dm.host.firefox.json" "allowed_extensions" $firefoxId

$defines = @("/DVersion=$Version", "/DNumber=$number", "/DBundle=$bundleDir", "/DManifests=$manifests", "/DOut=$releaseDir")
& $iscc /Qp @defines (Join-Path $repoRoot "installer\blood-dm.iss")
if ($LASTEXITCODE -ne 0) { throw "Inno Setup failed (exit $LASTEXITCODE)." }
$setupExe = Join-Path $releaseDir "blood-dm-setup-x64.exe"

$tar = Join-Path $env:SystemRoot "System32\tar.exe"
$mainZip = Join-Path $releaseDir "$bundleName.zip"
$chromiumZip = Join-Path $releaseDir "blood-dm-extension-chromium-$Version.zip"
$firefoxZip = Join-Path $releaseDir "blood-dm-extension-firefox-$Version.zip"

foreach ($z in @($mainZip, $chromiumZip, $firefoxZip)) {
    if (Test-Path -LiteralPath $z) { Remove-Item -Force -LiteralPath $z }
}

& $tar -a -c -f $mainZip -C $releaseDir $bundleName
if ($LASTEXITCODE -ne 0) { throw "tar failed creating $mainZip (exit $LASTEXITCODE)." }

& $tar -a -c -f $chromiumZip -C (Join-Path $extOut "chromium") .
if ($LASTEXITCODE -ne 0) { throw "tar failed creating $chromiumZip (exit $LASTEXITCODE)." }

& $tar -a -c -f $firefoxZip -C (Join-Path $extOut "firefox") .
if ($LASTEXITCODE -ne 0) { throw "tar failed creating $firefoxZip (exit $LASTEXITCODE)." }

$artifacts = @($setupExe, $mainZip, $chromiumZip, $firefoxZip)
$sumLines = foreach ($file in $artifacts) {
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
    "$hash  $(Split-Path -Leaf $file)"
}
$sumsPath = Join-Path $releaseDir "SHA256SUMS.txt"
[IO.File]::WriteAllText($sumsPath, (($sumLines -join "`n") + "`n"), $utf8NoBom)

Write-Host ""
Write-Host "Release artifacts ready in '$releaseDir':"
foreach ($file in ($artifacts + $sumsPath)) {
    $size = (Get-Item -LiteralPath $file).Length
    Write-Host ("  {0,-46} {1,10:N0} bytes" -f (Split-Path -Leaf $file), $size)
}
