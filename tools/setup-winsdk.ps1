#Requires -Version 7.0
<#
.SYNOPSIS
    Downloads a pinned Windows SDK into third_party/build/winsdk (no admin rights).
.DESCRIPTION
    Blood 0.0.21's pkg/ui needs the C signature of ID3D12DescriptorHeap::Get*HandleForHeapStart
    that takes an out-parameter. Windows SDK 10.0.19041 has the old one, so pkg/ui does not
    compile against it. tools/env.ps1 selects this copy when it is present.
.PARAMETER ArchiveDir
    Folder with already downloaded <package>.zip files. Their hashes are still checked.
#>
[CmdletBinding()]
param(
    [switch]$Force,
    [string]$ArchiveDir
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$version = "10.0.26100.9457"
$packages = [ordered]@{
    "microsoft.windows.sdk.cpp"     = "1C8B332ABBA402808880DDBA4D70E663F834DED44CF4771A2C191E9485E7CDCD"
    "microsoft.windows.sdk.cpp.x64" = "52BD17C63D3B6D268F385C358F34D0EB595B9C1DEB3273855ABD2EC5C095D132"
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $repoRoot "third_party\build\winsdk"
$marker = Join-Path $dest ".version"

if (-not $Force -and (Test-Path -LiteralPath $marker) -and (Get-Content -Raw $marker).Trim() -eq $version) {
    Write-Host "Windows SDK $version is already in '$dest'."
    return
}

$staging = "$dest.staging"
if (Test-Path -LiteralPath $staging) { Remove-Item -Recurse -Force -LiteralPath $staging }
New-Item -ItemType Directory -Force -Path $staging | Out-Null

if (-not $ArchiveDir) {
    $ArchiveDir = $staging
    $packages.Keys | ForEach-Object -Parallel {
        $ProgressPreference = "SilentlyContinue"
        Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/$_/$using:version/$_.$using:version.nupkg" -OutFile (Join-Path $using:staging "$_.zip")
    }
}

$tar = Join-Path $env:SystemRoot "System32\tar.exe"
$parts = @{
    "microsoft.windows.sdk.cpp"     = @("c/Include/10.0.26100.0/um", "c/Include/10.0.26100.0/shared", "c/Include/10.0.26100.0/ucrt", "c/Include/10.0.26100.0/winrt")
    "microsoft.windows.sdk.cpp.x64" = @("c/um/x64", "c/ucrt/x64")
}
foreach ($name in $packages.Keys) {
    $archive = Join-Path $ArchiveDir "$name.zip"
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash
    if ($hash -ne $packages[$name]) {
        throw "SHA-256 mismatch for $name ${version}: expected $($packages[$name]), got $hash."
    }
    $out = New-Item -ItemType Directory -Force -Path (Join-Path $staging $name)
    & $tar -xf $archive -C $out.FullName @($parts[$name])
    if ($LASTEXITCODE -ne 0) { throw "tar failed to extract $name (exit $LASTEXITCODE)." }
}

$sdk = Join-Path $staging "sdk"
New-Item -ItemType Directory -Force -Path $sdk | Out-Null
Move-Item (Join-Path $staging "microsoft.windows.sdk.cpp\c\Include\10.0.26100.0") (Join-Path $sdk "Include")
Move-Item (Join-Path $staging "microsoft.windows.sdk.cpp.x64\c") (Join-Path $sdk "Lib")
Set-Content -NoNewline -Path (Join-Path $sdk ".version") -Value $version

if (Test-Path -LiteralPath $dest) { Remove-Item -Recurse -Force -LiteralPath $dest }
Move-Item $sdk $dest
Remove-Item -Recurse -Force -LiteralPath $staging
Write-Host "Installed Windows SDK $version into '$dest'."
