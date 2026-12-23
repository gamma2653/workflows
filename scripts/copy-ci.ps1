<#
  Copies scripts/ci.ps1 to other repositories, or says which copies are out of date.

    ./scripts/copy-ci.ps1 ../App ../Site           # copy it
    ./scripts/copy-ci.ps1 -Check ../App ../Site    # exit code 1 when a copy differs
#>
[CmdletBinding()]
param([Parameter(Mandatory, ValueFromRemainingArguments)][string[]]$Repo, [switch]$Check)
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'ci.ps1'
$text = { param($path) (Test-Path -LiteralPath $path) ? ((Get-Content -Raw -LiteralPath $path) -replace "`r`n", "`n") : $null }
$old = 0
foreach ($r in $Repo) {
    $target = Join-Path (Resolve-Path -LiteralPath $r) 'scripts/ci.ps1'
    if ((& $text $target) -ceq (& $text $source)) { "$r is up to date"; continue }
    $old++
    if ($Check) { "$r differs"; continue }
    New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
    Copy-Item -LiteralPath $source -Destination $target
    "$r updated"
}
if ($Check -and $old) { exit 1 }
