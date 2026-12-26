#Requires -Version 7.0
<#
.SYNOPSIS
    Installs blood-dm-setup-x64.exe for the current user, asks the native messaging host as each browser does, and
    uninstalls it again.
.DESCRIPTION
    It uses the real registry keys and Start menu, so it stops when blood-dm is already installed.
.PARAMETER Setup
    The setup program.
#>
[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$Setup)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$hostName = "com.blood_dm.host"
$browsers = "Google\Chrome", "Microsoft\Edge", "BraveSoftware\Brave-Browser", "Mozilla"
$keys = $browsers | ForEach-Object { "HKCU:\Software\$_\NativeMessagingHosts\$hostName" }
$shortcut = Join-Path ([Environment]::GetFolderPath("Programs")) "blood-dm.lnk"
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{6E0B8C0E-6C8B-4B1B-9D53-7A1F4A2B9C61}_is1"
$default = Join-Path $env:LOCALAPPDATA "Programs\blood-dm"
$target = Join-Path ([IO.Path]::GetTempPath()) "blood-dm setup test $PID"

foreach ($place in @($keys) + $shortcut + $uninstallKey + $default) {
    if (Test-Path -LiteralPath $place) { throw "blood-dm is already installed ('$place'). Uninstall it first." }
}

if ((Get-Item -LiteralPath $runKey).GetValue("blood-dm")) { throw "blood-dm already starts with Windows. Turn that off in its settings first." }

function Invoke-Setup([string]$file, [string[]]$more) {
    $run = Start-Process -PassThru $file (@("/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART") + $more)
    if (-not $run.WaitForExit(120000)) { $run.Kill(); throw "'$file' did not end." }
    if ($run.ExitCode -ne 0) { throw "'$file' failed (exit $($run.ExitCode))." }
}

function Assert-That([bool]$good, [string]$what) {
    if (-not $good) { throw "Failed: $what" }
    Write-Host "ok  $what"
}

# 2 is a program with windows, and 3 one that runs in a console.
function Get-Subsystem([string]$path) {
    $bytes = [IO.File]::ReadAllBytes($path)
    $header = [BitConverter]::ToInt32($bytes, 0x3c)
    if ([BitConverter]::ToUInt32($bytes, $header) -ne 0x4550) { throw "'$path' is not a Windows program." }
    [BitConverter]::ToUInt16($bytes, $header + 0x5c)
}

# Starts the host of a manifest the way a browser does: one message each way, with its length in front.
function Get-HostAnswer([string]$manifest, [string[]]$callers, [string]$message) {
    $relative = (Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json).path
    $start = [Diagnostics.ProcessStartInfo]::new((Join-Path (Split-Path -Parent $manifest) $relative))
    foreach ($caller in $callers) { $start.ArgumentList.Add($caller) }
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $process = [Diagnostics.Process]::Start($start)
    $body = [Text.Encoding]::UTF8.GetBytes($message)
    $in = $process.StandardInput.BaseStream
    $in.Write([BitConverter]::GetBytes([uint32]$body.Length))
    $in.Write($body)
    $in.Close()
    $out = [IO.MemoryStream]::new()
    $copy = $process.StandardOutput.BaseStream.CopyToAsync($out)
    if (-not $copy.Wait(20000)) { $process.Kill(); throw "The host did not answer." }
    if ($out.Length -lt 4) { return "" }
    [Text.Encoding]::UTF8.GetString($out.ToArray(), 4, $out.Length - 4)
}

try {
    Invoke-Setup (Resolve-Path -LiteralPath $Setup).Path "/DIR=`"$target`""
    $stale = New-Item -Path (Join-Path $target "extension\chromium\stale.js")
    Assert-That (-not (Get-Item -LiteralPath $runKey).GetValue("blood-dm")) "the setup does not start blood-dm with Windows by itself"
    Invoke-Setup (Resolve-Path -LiteralPath $Setup).Path "/DIR=`"$target`""
    Assert-That (-not (Test-Path -LiteralPath $stale.FullName)) "an update removes old extension files"

    foreach ($name in "blood-dm.exe", "blood-dm-cli.exe", "blood-dm-host.exe", "libcurl-x64.dll", "fonts\InterVariable.ttf", "extension\chromium\manifest.json") {
        Assert-That (Test-Path -LiteralPath (Join-Path $target $name) -PathType Leaf) "$name is there"
    }
    # The linker flag in power/package.blood has to reach the app, and only the app.
    Assert-That ((Get-Subsystem (Join-Path $target "blood-dm.exe")) -eq 2) "the app opens no console window"
    foreach ($name in "blood-dm-cli.exe", "blood-dm-host.exe") {
        Assert-That ((Get-Subsystem (Join-Path $target $name)) -eq 3) "$name is a console program"
    }
    Assert-That (Test-Path -LiteralPath $shortcut) "the Start menu has a shortcut"
    # Without an address it only prints its usage, but it loads libcurl first.
    $usage = & (Join-Path $target "blood-dm-cli.exe") 2>&1 | Out-String
    Assert-That ($usage -match "usage:") "the CLI starts"

    foreach ($key in $keys) {
        $manifest = (Get-Item -LiteralPath $key).GetValue("")
        $json = Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json
        if ($key -like "*Mozilla*") {
            $callers = $manifest, $json.allowed_extensions[0]
            $message = '{"type":"connect","start":false,"origin":"moz-extension://01234567-89ab-cdef-0123-456789abcdef"}'
        } else {
            $callers = , $json.allowed_origins[0]
            $message = '{"type":"connect","start":false}'
        }
        $answer = Get-HostAnswer $manifest $callers $message
        # A copy that runs from another folder answers with its port.
        Assert-That ($answer -match '^\{"(error":"not_running"|port":)') "the host answers $($key.Split('\')[2])"
    }
    # As the switch in the settings of the app does.
    Set-ItemProperty -LiteralPath $runKey -Name "blood-dm" -Value "`"$target\blood-dm.exe`" --tray"
} finally {
    $uninstaller = Join-Path $target "unins000.exe"
    if (Test-Path -LiteralPath $uninstaller) { Invoke-Setup $uninstaller }
}

# The uninstaller deletes itself last, after its process has ended.
for ($i = 0; $i -lt 50 -and (Test-Path -LiteralPath $target); $i++) { Start-Sleep -Milliseconds 200 }
foreach ($place in @($keys) + $shortcut + $uninstallKey + $target) {
    Assert-That (-not (Test-Path -LiteralPath $place)) "uninstall removed $place"
}
Assert-That (-not (Get-Item -LiteralPath $runKey).GetValue("blood-dm")) "uninstall removed the start with Windows"
Write-Host "The setup program works."
