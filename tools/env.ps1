#Requires -Version 7.0
<#
.SYNOPSIS
    Puts Blood and LLVM on PATH for the current PowerShell session, and selects the
    project-local Windows SDK when tools/setup-winsdk.ps1 has installed it.
.EXAMPLE
    . .\tools\env.ps1
#>
Set-StrictMode -Version Latest

$bloodBin = Join-Path $env:LOCALAPPDATA "Programs\Blood\bin"
$llvmBin = Join-Path $env:ProgramFiles "LLVM\bin"

foreach ($tool in @((Join-Path $bloodBin "blood.exe"), (Join-Path $llvmBin "clang.exe"), (Join-Path $llvmBin "lld-link.exe"))) {
    if (-not (Test-Path -LiteralPath $tool)) {
        throw "Missing '$tool'. See 'Windows Prerequisites' in README.md."
    }
}

foreach ($dir in @($llvmBin, $bloodBin)) {
    if (($env:Path -split ";") -notcontains $dir) {
        $env:Path = "$dir;$env:Path"
    }
}

$sdk = Join-Path (Split-Path -Parent $PSScriptRoot) "third_party\build\winsdk"
if (Test-Path -LiteralPath (Join-Path $sdk ".version")) {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
    $vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if (-not $vs) { throw "No Visual Studio C++ x64 tools found. See 'Windows Prerequisites' in README.md." }
    $msvcVersion = (Get-Content -Raw (Join-Path $vs "VC\Auxiliary\Build\Microsoft.VCToolsVersion.default.txt")).Trim()
    $msvc = Join-Path $vs "VC\Tools\MSVC\$msvcVersion"

    # Clang and lld-link use INCLUDE and LIB instead of the registry's SDK when they are set.
    $env:INCLUDE = @("$msvc\include", "$sdk\Include\ucrt", "$sdk\Include\um", "$sdk\Include\shared", "$sdk\Include\winrt") -join ";"
    $env:LIB = @("$msvc\lib\x64", "$sdk\Lib\ucrt\x64", "$sdk\Lib\um\x64") -join ";"
}

# transport.curl needs this libcurl to compile, to link and to run. A Blood manifest cannot name
# folders outside its package. INCLUDE and LIB replace the default folders when they are set, so
# this works only together with the SDK from setup-winsdk.ps1.
$curl = Join-Path (Split-Path -Parent $PSScriptRoot) "third_party\build\curl"
if (Test-Path -LiteralPath (Join-Path $curl ".version")) {
    if ($env:INCLUDE -and $env:LIB) {
        if (($env:INCLUDE -split ";") -notcontains "$curl\include") { $env:INCLUDE = "$env:INCLUDE;$curl\include" }
        if (($env:LIB -split ";") -notcontains "$curl\lib") { $env:LIB = "$env:LIB;$curl\lib" }
    }
    if (($env:Path -split ";") -notcontains "$curl\dll") { $env:Path = "$curl\dll;$env:Path" }
}
