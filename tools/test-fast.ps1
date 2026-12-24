#Requires -Version 7.0
<#
.SYNOPSIS
    Runs the tests of the packages that changed, and of every package that uses one of them.
.DESCRIPTION
    Changed means: not committed yet, or different from the merge base with -Base. The slow tests stay out. Before a
    commit, run the whole gate from AGENTS.md.
.EXAMPLE
    pwsh -File tools/test-fast.ps1
.EXAMPLE
    pwsh -File tools/test-fast.ps1 -Base HEAD     # Only what is not committed yet
.EXAMPLE
    pwsh -File tools/test-fast.ps1 -List          # Shows the packages and runs nothing
#>
param(
    [string]$Base = "origin/main",
    # Every package, whatever changed.
    [switch]$All,
    [switch]$List
)
. (Join-Path $PSScriptRoot "env.ps1")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
    # `blood map --deps` knows this too, but it needs many seconds and lists the folders of all libraries.
    $workspace = Get-Content -Raw "workspace.blood"
    $members = [regex]::Match($workspace, '(?s)members:\s*\[(.*?)\]').Groups[1].Value
    $folders = [regex]::Matches($members, '"([^"]+)"') | ForEach-Object { $_.Groups[1].Value }
    if (-not $folders) { throw "workspace.blood names no members" }
    $names = @{}
    $users = @{}
    foreach ($folder in $folders) {
        $text = (Get-Content (Join-Path $folder "package.blood") | Where-Object { $_ -notmatch '^\s*//' }) -join "`n"
        $names[$folder] = [regex]::Match($text, '\bname:\s*"([^"]+)"').Groups[1].Value
        foreach ($dep in [regex]::Matches($text, 'Dep\s*\{\s*name:\s*"([^"]+)"')) {
            $users[$dep.Groups[1].Value] = @($users[$dep.Groups[1].Value]) + $names[$folder] | Where-Object { $_ }
        }
    }

    $changed = @()
    if (-not $All) {
        $from = git merge-base HEAD $Base
        if ($LASTEXITCODE -ne 0) { throw "Git does not know '$Base'. Name another one with -Base." }
        $changed = @(git diff --name-only $from) + @(git ls-files --others --exclude-standard)
        if ($LASTEXITCODE -ne 0) { throw "git could not list the changed files" }
    }
    $everything = $All -or ($changed | Where-Object { $_ -in "workspace.blood", "package.lock", "blood-lint.json" })
    $wanted = [Collections.Generic.SortedSet[string]]::new()
    $open = [Collections.Generic.Queue[string]]::new()
    if ($everything) {
        $names.Values | ForEach-Object { [void]$wanted.Add($_) }
    } else {
        # The deepest folder owns the file: app/core comes before app.
        $deepest = $folders | Sort-Object Length -Descending
        foreach ($file in $changed) {
            $owner = $deepest | Where-Object { $file.StartsWith("$_/") } | Select-Object -First 1
            if ($owner) { $open.Enqueue($names[$owner]) }
        }
        while ($open.Count -gt 0) {
            $name = $open.Dequeue()
            if ($wanted.Add($name)) { $users[$name] | Where-Object { $_ } | ForEach-Object { $open.Enqueue($_) } }
        }
    }
    if ($wanted.Count -eq 0) {
        Write-Host "No package changed."
        exit 0
    }
    Write-Host "$($wanted.Count) of $($folders.Count) packages: $($wanted -join ' ')"
    if ($List) { exit 0 }
    # One call for all of them, because two at once on one store stop each other.
    blood test @wanted --skip-tag slow
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
