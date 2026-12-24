#Requires -Version 5.1
<#
.SYNOPSIS
    Installs blood-dm for the current user (no admin rights) and connects it to the browsers.
.DESCRIPTION
    Copies the app, its native messaging host, libcurl and the browser extension into one folder, registers the host
    for Chrome, Edge, Brave and Firefox, and adds a shortcut to the Start menu. Firefox relatives such as Zen,
    LibreWolf and Floorp look in the place of Firefox. It never touches the downloads or the data folder of the app,
    %LOCALAPPDATA%\blood-dm.
.PARAMETER Source
    The folder with app.exe and blood-dm-host.exe.
.PARAMETER Build
    Builds both programs into Source first. Needs PowerShell 7, see tools/env.ps1.
.PARAMETER Uninstall
    Removes what this script installed, and nothing else.
.PARAMETER Target
    The folder of the installed programs.
.PARAMETER RegistryRoot
    The key that stands for HKCU:\Software. For tests.
.PARAMETER StartMenu
    The folder for the shortcut. For tests.
.EXAMPLE
    pwsh -File tools\install.ps1 -Build
.EXAMPLE
    pwsh -File tools\install.ps1 -Uninstall
#>
[CmdletBinding()]
param(
    [string]$Source,
    [switch]$Build,
    [switch]$Uninstall,
    [string]$Target = (Join-Path $env:LOCALAPPDATA "Programs\blood-dm"),
    [string]$RegistryRoot = "HKCU:\Software",
    [string]$StartMenu = [Environment]::GetFolderPath("Programs")
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$hostName = "com.blood_dm.host"

function Get-FullPath([string]$path) {
    $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($path).TrimEnd("\")
}

if (-not $Source) { $Source = Join-Path $repoRoot "target" }
$Source = Get-FullPath $Source
$Target = Get-FullPath $Target
$StartMenu = Get-FullPath $StartMenu

$app = Join-Path $Target "blood-dm.exe"
$hostExe = Join-Path $Target "blood-dm-host.exe"
$curl = Join-Path $Target "libcurl-x64.dll"
$fonts = Join-Path $Target "fonts"
$fontNames = @(
    "InterVariable.ttf",
    "Inter-LICENSE.txt",
    "OpenMono-Medium.ttf",
    "OpenMono-Bold.ttf",
    "OpenMono-LICENSE.txt"
)
# Versions up to 0.6.0 installed this one.
$oldFont = Join-Path $fonts "OpenMonoKinky-Regular.ttf"
$extension = Join-Path $Target "extension"
$chromiumManifest = Join-Path $Target "$hostName.json"
$firefoxManifest = Join-Path $Target "$hostName.firefox.json"
$shortcut = Join-Path $StartMenu "blood-dm.lnk"
$runKey = "$RegistryRoot\Microsoft\Windows\CurrentVersion\Run"
$browsers = [ordered]@{
    "Google\Chrome"               = $chromiumManifest
    "Microsoft\Edge"              = $chromiumManifest
    "BraveSoftware\Brave-Browser" = $chromiumManifest
    "Mozilla"                     = $firefoxManifest
}

function Get-HostKey([string]$browser) { "$RegistryRoot\$browser\NativeMessagingHosts\$hostName" }

function Assert-NotRunning {
    foreach ($process in Get-Process -Name "blood-dm", "blood-dm-host" -ErrorAction SilentlyContinue) {
        if ($process.Path -eq $app) { throw "blood-dm is running. Right-click its icon near the clock and choose Quit, then start this script again." }
        if ($process.Path -eq $hostExe) { throw "A browser uses blood-dm-host.exe. Close the browser, then start this script again." }
    }
}

# Windows PowerShell follows a link when it deletes a folder, and would empty the folder behind it.
function Remove-Extension {
    if (-not (Test-Path -LiteralPath $extension)) { return }
    if ((Get-Item -Force -LiteralPath $extension).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "'$extension' is a link to another folder. Remove the link, then start this script again."
    }
    Remove-Item -Recurse -Force -LiteralPath $extension
}

function Get-ShortcutTarget {
    (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut).TargetPath
}

if ($Uninstall) {
    Assert-NotRunning
    foreach ($browser in $browsers.Keys) {
        $key = Get-HostKey $browser
        # Another copy of blood-dm can have registered itself after this one.
        if ((Test-Path -LiteralPath $key) -and (Get-Item -LiteralPath $key).GetValue("") -eq $browsers[$browser]) {
            Remove-Item -LiteralPath $key
        }
    }
    # The switch "Start blood-dm when Windows starts" writes this one. Another copy of blood-dm can own it.
    if ((Test-Path -LiteralPath $runKey) -and "$((Get-Item -LiteralPath $runKey).GetValue("blood-dm"))".StartsWith("`"$app`"", "OrdinalIgnoreCase")) {
        Remove-ItemProperty -LiteralPath $runKey -Name "blood-dm"
    }
    if ((Test-Path -LiteralPath $shortcut) -and (Get-ShortcutTarget) -eq $app) { Remove-Item -LiteralPath $shortcut }
    Remove-Extension
    $removeFiles = @($app, $hostExe, $curl, $chromiumManifest, $firefoxManifest) + ($fontNames | ForEach-Object { Join-Path $fonts $_ }) + $oldFont
    foreach ($file in $removeFiles) {
        if (Test-Path -LiteralPath $file) { Remove-Item -Force -LiteralPath $file }
    }
    foreach ($folder in $fonts, $Target) {
        if ((Test-Path -LiteralPath $folder) -and -not (Get-ChildItem -Force -LiteralPath $folder)) { Remove-Item -LiteralPath $folder }
    }
    Write-Host "Removed blood-dm from '$Target'. Your downloads and settings are still there."
    return
}

function Get-Id([string]$name) {
    $file = Join-Path $repoRoot "ipc\src\ipc.blood"
    $found = Select-String -LiteralPath $file -Pattern "^pub const ${name}: str = `"([^`"]+)`"$"
    if (-not $found) { throw "'$file' has no $name." }
    $found.Matches[0].Groups[1].Value
}

$chromiumId = Get-Id "EXTENSION_ID"
$firefoxId = Get-Id "FIREFOX_ID"

if ($Build) {
    New-Item -ItemType Directory -Force -Path $Source | Out-Null
    $env:BDM_BUILD_ROOT = $repoRoot
    $env:BDM_BUILD_OUT = $Source
    try {
        & pwsh -NoProfile -Command {
            $ErrorActionPreference = "Stop"
            Set-Location -LiteralPath $env:BDM_BUILD_ROOT
            . .\tools\env.ps1
            blood build app.main -o (Join-Path $env:BDM_BUILD_OUT "app.exe")
            if ($LASTEXITCODE -ne 0) { exit 1 }
            blood build host.main -o (Join-Path $env:BDM_BUILD_OUT "blood-dm-host.exe")
            if ($LASTEXITCODE -ne 0) { exit 1 }
        }
        if ($LASTEXITCODE -ne 0) { throw "The build failed." }
    } finally {
        Remove-Item Env:\BDM_BUILD_ROOT, Env:\BDM_BUILD_OUT
    }
}

$files = [ordered]@{
    (Join-Path $Source "app.exe")                                        = $app
    (Join-Path $Source "blood-dm-host.exe")                              = $hostExe
    (Join-Path $repoRoot "third_party\build\curl\dll\libcurl-x64.dll") = $curl
}
foreach ($fontName in $fontNames) {
    $files[(Join-Path $repoRoot "assets\fonts\$fontName")] = Join-Path $fonts $fontName
}
foreach ($file in $files.Keys) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
        throw "Missing '$file'. Run tools\setup-curl.ps1 once, and this script with -Build."
    }
}
Assert-NotRunning

# Blood builds console programs. Without this change of the header, a black window opens together with the app.
function Set-WindowsProgram([string]$path) {
    $bytes = [IO.File]::ReadAllBytes($path)
    $header = [BitConverter]::ToInt32($bytes, 0x3c)
    if ([BitConverter]::ToUInt32($bytes, $header) -ne 0x4550) { throw "'$path' is not a Windows program." }
    $subsystem = $header + 0x5c
    $bytes[$subsystem] = 2
    $bytes[$subsystem + 1] = 0
    [IO.File]::WriteAllBytes($path, $bytes)
}

function Write-Manifest([string]$path, [string]$callers, [string]$caller) {
    $manifest = [ordered]@{
        name        = $hostName
        description = "Connects the browser with blood-dm"
        path        = $hostExe
        type        = "stdio"
        $callers    = @($caller)
    }
    [IO.File]::WriteAllText($path, (ConvertTo-Json $manifest), (New-Object Text.UTF8Encoding $false))
}

New-Item -ItemType Directory -Force -Path $Target, $fonts, $StartMenu | Out-Null
foreach ($file in $files.Keys) { Copy-Item -Force -LiteralPath $file -Destination $files[$file] }
if (Test-Path -LiteralPath $oldFont) { Remove-Item -Force -LiteralPath $oldFont }
Set-WindowsProgram $app

Remove-Extension
& (Join-Path $PSScriptRoot "extension.ps1") -Out $extension | Out-Null

Write-Manifest $chromiumManifest "allowed_origins" "chrome-extension://$chromiumId/"
Write-Manifest $firefoxManifest "allowed_extensions" $firefoxId
foreach ($browser in $browsers.Keys) { New-Item -Force -Path (Get-HostKey $browser) -Value $browsers[$browser] | Out-Null }

$link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
$link.TargetPath = $app
$link.WorkingDirectory = $Target
$link.Save()

Write-Host "Installed blood-dm in '$Target'."
Write-Host "Load the extension in each browser that you use:"
Write-Host "  Chrome, Edge, Brave: on the extensions page, turn on developer mode, choose 'Load unpacked' and '$extension\chromium'."
Write-Host "  Firefox: on about:debugging, choose 'This Firefox', 'Load Temporary Add-on' and '$extension\firefox\manifest.json'."
