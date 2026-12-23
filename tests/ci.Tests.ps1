#Requires -Modules @{ ModuleName = 'Pester'; ModuleVersion = '5.0' }
# scripts/ci.ps1: runs a repository's CI here and signs the commit. With real git and real Windows
# jobs, on a repository made here. The Linux jobs need Docker and are not run by these tests.

BeforeDiscovery { $script:NoWindows = -not $IsWindows }
BeforeAll {
    $script:Pwsh = (Get-Process -Id $PID).Path
    function Invoke-TestGit([string[]]$GitArgs) {
        $out = & git -C $Repo @GitArgs 2>&1
        if ($LASTEXITCODE -ne 0) { throw "git $($GitArgs -join ' ') failed: $out" }
        (@($out) -join "`n").Trim()
    }
    function Set-TestCi([object[]]$Jobs, [string]$Message = 'Change it') {
        ConvertTo-Json @{ jobs = $Jobs } -Depth 5 | Set-Content (Join-Path $Repo 'ci.json')
        Invoke-TestGit @('add', '--all') | Out-Null
        Invoke-TestGit @('commit', '--quiet', '--allow-empty', '-m', $Message) | Out-Null
    }
    function Invoke-TestCi { $script:said = (& $Pwsh -NoProfile -NonInteractive -File (Join-Path $Repo 'scripts/ci.ps1') @args 2>&1 | Out-String); $LASTEXITCODE }
    function Get-TestLine { "CI-Passed: $(Invoke-TestGit @('rev-parse', 'HEAD^{tree}'))" }
    function Get-TestMessage { (Invoke-TestGit @('log', '-1', '--format=%B')) -split "`n" }
}

Describe 'scripts/ci.ps1' -Skip:$NoWindows {
    BeforeEach {
        $script:Repo = Join-Path $TestDrive ([guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Force (Join-Path $Repo 'scripts') | Out-Null
        Copy-Item (Join-Path $PSScriptRoot '../scripts/ci.ps1') (Join-Path $Repo 'scripts/ci.ps1')
        & git init --quiet --initial-branch=main $Repo
        foreach ($s in @('user.name', 'test'), @('user.email', 'test@example.invalid'), @('commit.gpgsign', 'false'), @('core.autocrlf', 'false'), @('core.safecrlf', 'false')) { Invoke-TestGit (@('config') + $s) | Out-Null }
        $script:good = @{ name = 'good'; on = 'windows'; run = @('cmd /c exit 0', 'if ($env:TEST_TOKEN) { throw "a credential got in" }') }
    }
    It 'signs a commit that was not pushed by amending it, keeps its message, and leaves staged changes out' {
        Set-TestCi @($good) "Add it`n`nWhy it is there."
        Set-Content (Join-Path $Repo 'staged.txt') 'x'; Invoke-TestGit @('add', 'staged.txt') | Out-Null
        $env:TEST_TOKEN = 'x'
        try { Invoke-TestCi | Should -Be 0 -Because $said } finally { $env:TEST_TOKEN = $null }
        Get-TestMessage | Should -Contain 'Why it is there.'
        Get-TestMessage | Should -Contain (Get-TestLine)
        Invoke-TestGit @('rev-list', '--count', 'HEAD') | Should -Be '1'
        Invoke-TestGit @('status', '--porcelain') | Should -Be 'A  staged.txt'
        Invoke-TestCi -Verify | Should -Be 0
    }
    It 'puts an empty signed commit on top of one that was pushed' {
        Set-TestCi @($good)
        $remote = "$Repo.git"; & git init --quiet --bare $remote
        Invoke-TestGit @('remote', 'add', 'origin', $remote) | Out-Null; Invoke-TestGit @('push', '--quiet', 'origin', 'main') | Out-Null
        $was = Invoke-TestGit @('rev-parse', 'HEAD')
        Invoke-TestCi | Should -Be 0 -Because $said
        Invoke-TestGit @('rev-parse', 'HEAD^') | Should -Be $was
        Invoke-TestGit @('diff', '--name-only', 'HEAD^', 'HEAD') | Should -BeNullOrEmpty
        Get-TestMessage | Should -Contain (Get-TestLine)
    }
    It 'does not take a signature for other files' {
        Set-TestCi @($good); Invoke-TestCi | Should -Be 0
        $line = Get-TestLine
        Set-Content (Join-Path $Repo 'later.txt') 'x'
        Set-TestCi @($good) "Later`n`n$line"
        Invoke-TestCi -Verify | Should -Be 1
    }
    It 'signs nothing when a job fails, and stops that job at the line that failed' {
        Set-TestCi @($good, @{ name = 'bad'; on = 'windows'; run = @('cmd /c exit 3', 'Write-Output NOT-REACHED') }, @{ name = 'thrown'; on = 'windows'; run = @('throw "boom"') })
        $result = Join-Path $TestDrive 'result.json'
        Invoke-TestCi -ResultFile $result | Should -Be 1
        $said | Should -Not -Match 'NOT-REACHED'
        Get-TestMessage | Should -Not -Contain (Get-TestLine)
        $r = Get-Content $result -Raw | ConvertFrom-Json
        $r.status | Should -Be 'failed'
        ($r.jobs | Where-Object name -eq 'good').status | Should -Be 'passed'
        ($r.jobs | Where-Object name -eq 'thrown').output | Should -Match 'boom'
    }
    It 'signs nothing after a run of some of the jobs' {
        Set-TestCi @($good, @{ name = 'other'; on = 'windows'; run = @('exit 0') })
        Invoke-TestCi good | Should -Be 0
        Invoke-TestCi -Verify | Should -Be 1
    }
    It 'does not change how native commands fail inside the code under test' {
        Set-TestCi @(@{ name = 'inner'; on = 'windows'; run = @('function Test-It { cmd /c exit 4; "went on with $LASTEXITCODE"; $global:LASTEXITCODE = 0 }; if ((Test-It) -ne "went on with 4") { throw "changed" }') })
        Invoke-TestCi | Should -Be 0 -Because $said
    }
    It 'keeps its jobs on the processors it is given, below normal priority' {
        Set-TestCi @(@{ name = 'limits'; on = 'windows'; run = @('$p = Get-Process -Id $PID; if ("$($p.PriorityClass) $($p.ProcessorAffinity)" -ne "BelowNormal 1") { throw "$($p.PriorityClass) $($p.ProcessorAffinity)" }') })
        Invoke-TestCi -Cpus 1 | Should -Be 0 -Because $said
    }
    It 'with -ConfigRev, refuses a commit that changes ci.json' {
        Set-TestCi @($good)
        $trusted = Invoke-TestGit @('rev-parse', 'HEAD')
        Set-TestCi @(@{ name = 'good'; on = 'windows'; run = @('exit 0') })
        Invoke-TestCi -NoSign -ConfigRev $trusted | Should -Be 2
        $said | Should -Match 'changes ci.json'
    }
    It 'says what is wrong with a ci.json it cannot use' {
        Set-TestCi @(@{ name = 'x'; on = 'mars'; run = @('exit 0') })
        Invoke-TestCi | Should -Be 2
        $said | Should -Match 'must be linux or windows'
    }
}
