#Requires -Version 5.1
<#
.SYNOPSIS
    Syncs the project-scoped Blood skill (.agents/skills/blood) from the locally
    installed Blood toolchain on Windows.
#>
[CmdletBinding()]
param(
    [string]$BloodInstallRoot = (Join-Path $env:LOCALAPPDATA "Programs\Blood")
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$src = Join-Path $BloodInstallRoot "share\blood\skill"
if (-not (Test-Path -LiteralPath (Join-Path $src "SKILL.md"))) {
    throw "Blood skill not found at '$src'. Verify Blood is installed or pass -BloodInstallRoot."
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$dst = Join-Path $repoRoot ".agents\skills\blood"

New-Item -ItemType Directory -Force -Path (Join-Path $dst "references") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $dst "examples") | Out-Null

Copy-Item -Force (Join-Path $src "SKILL.md") (Join-Path $dst "SKILL.md")
if (Test-Path -LiteralPath (Join-Path $src ".version")) {
    Copy-Item -Force (Join-Path $src ".version") (Join-Path $dst ".version")
}
Copy-Item -Force (Join-Path $src "references\*") (Join-Path $dst "references\")
Copy-Item -Force -Recurse (Join-Path $src "examples\*") (Join-Path $dst "examples\")

$ver = if (Test-Path -LiteralPath (Join-Path $dst ".version")) {
    (Get-Content -Raw (Join-Path $dst ".version")).Trim()
} else {
    "unknown"
}

Write-Host "Synced Blood skill ($ver) from '$src' -> '$dst'."
Write-Host "Excluded pkg.sig and std.sig (use 'blood map --sig' or read them from '$src')."
