#Requires -Version 5.1
<#
.SYNOPSIS
    Makes the folders chromium and firefox from extension/, ready to load or pack.
.PARAMETER Out
    The folder for both.
#>
[CmdletBinding()]
param([string]$Out)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repoRoot "extension"
if (-not $Out) { $Out = Join-Path $repoRoot "target\extension" }
$shared = "background.js", "popup.html", "popup.css", "popup.js", "src", "icons"
$manifests = @{ chromium = "manifest.json"; firefox = "manifest.firefox.json" }

foreach ($browser in $manifests.Keys) {
    $dest = Join-Path $Out $browser
    if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    foreach ($name in $shared) { Copy-Item -LiteralPath (Join-Path $source $name) -Destination $dest -Recurse }
    Copy-Item -LiteralPath (Join-Path $source $manifests[$browser]) -Destination (Join-Path $dest "manifest.json")
    Write-Output $dest
}
