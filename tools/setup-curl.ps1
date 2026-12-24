#Requires -Version 7.0
<#
.SYNOPSIS
    Downloads a pinned libcurl into third_party/build/curl (no admin rights).
.DESCRIPTION
    Installs the official Windows x64 build from curl.se: headers, libcurl-x64.dll, curl.exe and
    libcurl.lib, an import library that lld-link accepts (the shipped one is for MinGW).
    tools/env.ps1 puts its dll folder on PATH, which is how programs find the DLL. That folder
    holds nothing else, so this curl.exe does not hide the one of the system.
.PARAMETER Archive
    An already downloaded zip. Its hash is still checked.
#>
[CmdletBinding()]
param(
    [switch]$Force,
    [string]$Archive
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$version = "8.24.0_4"
$sha256 = "0DDE57ADCDB805C3EB0A1200D944527C19C16BDDC84C5465CE3EFDAD7B4E4064"
$name = "curl-$version-win64-mingw"

$repoRoot = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $repoRoot "third_party\build\curl"
$marker = Join-Path $dest ".version"

if (-not $Force -and (Test-Path -LiteralPath $marker) -and (Get-Content -Raw $marker).Trim() -eq $version) {
    Write-Host "curl $version is already in '$dest'."
    return
}

$dlltool = Join-Path $env:ProgramFiles "LLVM\bin\llvm-dlltool.exe"
if (-not (Test-Path -LiteralPath $dlltool)) {
    throw "Missing '$dlltool'. See 'Windows Prerequisites' in README.md."
}

$staging = "$dest.staging"
if (Test-Path -LiteralPath $staging) { Remove-Item -Recurse -Force -LiteralPath $staging }
New-Item -ItemType Directory -Force -Path $staging | Out-Null

if (-not $Archive) {
    $Archive = Join-Path $staging "$name.zip"
    Invoke-WebRequest "https://curl.se/windows/dl-$version/$name.zip" -OutFile $Archive
}
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $Archive).Hash
if ($hash -ne $sha256) { throw "SHA-256 mismatch for ${name}: expected $sha256, got $hash." }

$tar = Join-Path $env:SystemRoot "System32\tar.exe"
& $tar -xf $Archive -C $staging
if ($LASTEXITCODE -ne 0) { throw "tar failed to extract $name (exit $LASTEXITCODE)." }

$root = Join-Path $staging $name
& $dlltool -m i386:x86-64 -D libcurl-x64.dll -d (Join-Path $root "bin\libcurl-x64.def") -l (Join-Path $root "lib\libcurl.lib")
if ($LASTEXITCODE -ne 0) { throw "llvm-dlltool failed (exit $LASTEXITCODE)." }
$dll = New-Item -ItemType Directory -Path (Join-Path $root "dll")
Copy-Item -LiteralPath (Join-Path $root "bin\libcurl-x64.dll") -Destination $dll
Set-Content -NoNewline -Path (Join-Path $root ".version") -Value $version

if (Test-Path -LiteralPath $dest) { Remove-Item -Recurse -Force -LiteralPath $dest }
Move-Item $root $dest
Remove-Item -Recurse -Force -LiteralPath $staging
Write-Host "Installed curl $version into '$dest'."
