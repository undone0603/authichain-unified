<#
.SYNOPSIS
  Safely and idempotently links AuthiChain's real modular packages and pilot assets
  into root-level packages\ paths without duplicating code.

.DESCRIPTION
  Verified against undone0603/authichain-unified (main, 7,368 entries): no path named
  autopen / auto-pen / auto_pen / playdough exists on main. This script therefore links
  the real existing repo bases (x402-core, authichain-com, authichain-signal,
  dpp-evidence-audit, a2a-post-probe, a2a-card-evidence-audit, autonomy-probes,
  estate-discovery) plus optional local/Downloads artifacts and skills\autopen-pilot.

  Supports -WhatIf for dry-run inspection. Never overwrites real directories or files
  and never touches protected PRs (#2990, #3005, #3065, #3025, #3076) or main.

  If Developer Mode or Administrator privileges are disabled and New-Item
  -ItemType SymbolicLink fails for a directory, use the printed Directory Junction
  fallback command:
      cmd /c mklink /J "<LinkPath>" "<TargetPath>"
  or re-run with -UseJunctionFallback.
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'Low')]
param(
    [string]$RepoRoot = 'C:\Users\rac\authichain-unified.worktrees\self-building-core',
    [string]$DownloadsDir = (Join-Path $env:USERPROFILE 'Downloads'),
    [switch]$UseJunctionFallback
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $RepoRoot)) {
    throw "RepoRoot not found: $RepoRoot"
}

$ResolvedRepoRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
$PackagesDir = Join-Path $ResolvedRepoRoot 'packages'

function Resolve-FirstExisting {
    param([string[]]$Candidates)
    foreach ($candidate in $Candidates) {
        if (-not [string]::IsNullOrWhiteSpace($candidate) -and (Test-Path -LiteralPath $candidate)) {
            return (Resolve-Path -LiteralPath $candidate).Path
        }
    }
    return $null
}

$Mappings = @(
    @{
        Name       = 'x402-core'
        Candidates = @(
            (Join-Path $ResolvedRepoRoot 'src\lib')
        )
        IsFile     = $false
    },
    @{
        Name       = 'authichain-com'
        Candidates = @(
            (Join-Path $ResolvedRepoRoot 'workers\authichain-com')
        )
        IsFile     = $false
    },
    @{
        Name       = 'authichain-signal'
        Candidates = @(
            (Join-Path $ResolvedRepoRoot 'workers\authichain-signal')
        )
        IsFile     = $false
    },
    @{
        Name       = 'dpp-evidence-audit'
        Candidates = @(
            (Join-Path $ResolvedRepoRoot 'skills\authichain-dpp-evidence-audit')
        )
        IsFile     = $false
    },
    @{
        Name       = 'a2a-post-probe'
        Candidates = @(
            (Join-Path $ResolvedRepoRoot 'scripts\a2a_post_probe.py')
        )
        IsFile     = $true
    },
    @{
        Name       = 'a2a-card-evidence-audit'
        Candidates = @(
            (Join-Path $ResolvedRepoRoot 'scripts\alliances\a2a-card-evidence-audit.mjs')
        )
        IsFile     = $true
    },
    @{
        Name       = 'autonomy-probes'
        Candidates = @(
            (Join-Path $ResolvedRepoRoot 'scripts\autonomy\probes.mjs')
        )
        IsFile     = $true
    },
    @{
        Name       = 'estate-discovery'
        Candidates = @(
            (Join-Path $ResolvedRepoRoot 'workers\_shared\estate-agent-discovery.ts')
        )
        IsFile     = $true
    },
    @{
        Name       = 'playdough'
        Candidates = @(
            (Join-Path $ResolvedRepoRoot 'workers\playdough')
        )
        IsFile     = $false
    },
    @{
        Name       = 'agent-trade-fair'
        Candidates = @(
            (Join-Path $ResolvedRepoRoot 'agent_trade_fair_mvp'),
            (Join-Path $DownloadsDir 'agent_trade_fair_mvp')
        )
        IsFile     = $false
    },
    @{
        Name       = 'discovery-probe-v2'
        Candidates = @(
            (Join-Path $ResolvedRepoRoot 'agent_discovery_probe_v2.py'),
            (Join-Path $DownloadsDir 'agent_discovery_probe_v2.py')
        )
        IsFile     = $true
    },
    @{
        Name       = 'autopen-pilot'
        Candidates = @(
            (Join-Path $ResolvedRepoRoot 'skills\autopen-pilot')
        )
        IsFile     = $false
    }
)

if (-not (Test-Path -LiteralPath $PackagesDir)) {
    if ($PSCmdlet.ShouldProcess($PackagesDir, 'Create packages directory')) {
        New-Item -ItemType Directory -Path $PackagesDir -Force | Out-Null
    }
}

$Created = 0
$Skipped = 0
$Warnings = 0

foreach ($map in $Mappings) {
    $linkPath = Join-Path $PackagesDir $map.Name
    $targetPath = Resolve-FirstExisting -Candidates $map.Candidates

    if (-not $targetPath) {
        Write-Host "[SKIP] $($map.Name): target not found (checked: $($map.Candidates -join ', '))" -ForegroundColor DarkGray
        $Skipped++
        continue
    }

    if (Test-Path -LiteralPath $linkPath) {
        $item = Get-Item -LiteralPath $linkPath -Force
        $isReparse = [bool]($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)

        if (-not $isReparse) {
            Write-Warning "[REFUSE] $($map.Name): '$linkPath' is a real directory or file; refusing to overwrite."
            $Warnings++
            continue
        }

        $existingTarget = $null
        if ($item.Target) {
            $rawTarget = if ($item.Target -is [array]) { $item.Target[0] } else { $item.Target }
            if (Test-Path -LiteralPath $rawTarget) {
                $existingTarget = (Resolve-Path -LiteralPath $rawTarget).Path
            } else {
                $existingTarget = $rawTarget
            }
        }

        if ($existingTarget -and ($existingTarget.TrimEnd('\') -ieq $targetPath.TrimEnd('\'))) {
            Write-Host "[OK]   $($map.Name): already linked -> $targetPath" -ForegroundColor Green
            $Skipped++
            continue
        }

        Write-Warning "[WARN] $($map.Name): existing link points to '$existingTarget' (expected '$targetPath'); leaving unchanged."
        $Warnings++
        continue
    }

    if ($PSCmdlet.ShouldProcess($linkPath, "Create symbolic link -> $targetPath")) {
        try {
            New-Item -ItemType SymbolicLink -Path $linkPath -Target $targetPath -ErrorAction Stop | Out-Null
            Write-Host "[LINK] $($map.Name): $linkPath -> $targetPath" -ForegroundColor Cyan
            $Created++
        } catch {
            if (-not $map.IsFile) {
                $junctionCmd = "cmd /c mklink /J `"$linkPath`" `"$targetPath`""
                if ($UseJunctionFallback) {
                    Write-Host "[FALLBACK] SymbolicLink failed; creating Directory Junction: $junctionCmd" -ForegroundColor Yellow
                    & cmd.exe /c mklink /J "$linkPath" "$targetPath" | Out-Null
                    if ($LASTEXITCODE -eq 0) {
                        Write-Host "[JUNC] $($map.Name): $linkPath -> $targetPath" -ForegroundColor Cyan
                        $Created++
                        continue
                    }
                }
                Write-Warning "[FAIL] $($map.Name): SymbolicLink failed (Developer Mode or Admin may be off). Directory Junction fallback: $junctionCmd"
            } else {
                Write-Warning "[FAIL] $($map.Name): SymbolicLink failed for file (Developer Mode or Admin may be required): $($_.Exception.Message)"
            }
            $Warnings++
        }
    } else {
        Write-Host "[DRY]  $($map.Name): would link $linkPath -> $targetPath" -ForegroundColor Yellow
    }
}

Write-Host ""
Write-Host "Summary: created=$Created, skipped/already-ok=$Skipped, warnings=$Warnings"
