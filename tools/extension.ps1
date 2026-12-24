#Requires -Version 5.1
<#
.SYNOPSIS
    Makes the folders chromium and firefox from extension/, ready to load or pack.
.PARAMETER Out
    The folder for both.
.PARAMETER Version
    Release tag, such as v0.4.0. Without it the manifests keep their own version.
#>
[CmdletBinding()]
param([string]$Out, [string]$Version)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repoRoot "extension"
if (-not $Out) { $Out = Join-Path $repoRoot "target\extension" }
$shared = "background.js", "popup.html", "popup.css", "popup.js", "src", "icons"
$manifests = @{ chromium = "manifest.json"; firefox = "manifest.firefox.json" }

function Edit-Manifest([string]$text, [string]$pattern, [string]$replacement) {
    if (-not [regex]::IsMatch($text, $pattern)) { throw "The manifest has no match for '$pattern'." }
    [regex]::Replace($text, $pattern, $replacement)
}

# Browsers accept only numbers and dots.
$number = ""
if ($Version) {
    if ($Version -notmatch '^v?(\d+\.\d+\.\d+)(-[0-9A-Za-z.-]+)?$') { throw "'$Version' is not a version such as v0.4.0." }
    $number = $Matches[1]
}

foreach ($browser in $manifests.Keys) {
    $dest = Join-Path $Out $browser
    if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    foreach ($name in $shared) { Copy-Item -LiteralPath (Join-Path $source $name) -Destination $dest -Recurse }

    $text = [IO.File]::ReadAllText((Join-Path $source $manifests[$browser]))
    if ($number) { $text = Edit-Manifest $text '(?m)^  "version": "[^"]+"' "  `"version`": `"$number`"" }
    [IO.File]::WriteAllText((Join-Path $dest "manifest.json"), $text, (New-Object Text.UTF8Encoding $false))
    Write-Output $dest
}
