#Requires -Version 7.0
<#
.SYNOPSIS
    Installs a pinned Inno Setup into third_party/build/inno (no admin rights). It makes blood-dm-setup-x64.exe.
#>
[CmdletBinding()]
param([switch]$Force)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$version = "6.7.4"
$sha256 = "A549929319F9120716677C685535CA4671E4B937B5FDC87E2585F32D8EB30E8C"

$repoRoot = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $repoRoot "third_party\build\inno"
$marker = Join-Path $dest ".version"

if (-not $Force -and (Test-Path -LiteralPath $marker) -and (Get-Content -Raw $marker).Trim() -eq $version) {
    Write-Host "Inno Setup $version is already in '$dest'."
    return
}

$setup = Join-Path ([IO.Path]::GetTempPath()) "innosetup-$version-$PID.exe"
try {
    Invoke-WebRequest "https://github.com/jrsoftware/issrc/releases/download/is-$($version -replace '\.', '_')/innosetup-$version.exe" -OutFile $setup
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $setup).Hash
    if ($hash -ne $sha256) { throw "SHA-256 mismatch for Inno Setup: expected $sha256, got $hash." }

    if (Test-Path -LiteralPath $dest) { Remove-Item -Recurse -Force -LiteralPath $dest }
    # Portable mode adds no uninstaller, no registry keys and no shortcuts to the PC.
    $run = Start-Process -Wait -PassThru $setup "/PORTABLE=1", "/CURRENTUSER", "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/DIR=`"$dest`""
    if ($run.ExitCode -ne 0) { throw "The setup of Inno Setup failed (exit $($run.ExitCode))." }
} finally {
    Remove-Item -Force -LiteralPath $setup -ErrorAction SilentlyContinue
}
if (-not (Test-Path -LiteralPath (Join-Path $dest "ISCC.exe"))) { throw "'$dest' has no ISCC.exe." }
Set-Content -NoNewline -Path $marker -Value $version
Write-Host "Installed Inno Setup $version into '$dest'."
