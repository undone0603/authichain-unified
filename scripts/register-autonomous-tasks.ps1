<#
.SYNOPSIS
  Registers AuthiChain Autonomous Tasks in Windows Task Scheduler for 100% hands-free founder freedom.
#>

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PulseScript = Join-Path $ScriptDir "autonomous-daily-pulse.ps1"
$NodeExe = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $NodeExe) { $NodeExe = "C:\Program Files\nodejs\node.exe" }
$PowerShellExe = (Get-Command powershell.exe -ErrorAction SilentlyContinue).Source
if (-not $PowerShellExe) { $PowerShellExe = "powershell.exe" }

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "Registering AuthiChain Autonomous Background Tasks..." -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# 1. Daily Autonomous Health & Control-Plane Pulse (8:00 AM)
$Task1Name = "AuthiChain Daily Health Pulse"
$Action1 = New-ScheduledTaskAction -Execute $PowerShellExe -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$PulseScript`"" -WorkingDirectory (Split-Path -Parent $ScriptDir)
$Trigger1 = New-ScheduledTaskTrigger -Daily -At 8:00AM
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RunOnlyIfNetworkAvailable

try {
    Register-ScheduledTask -TaskName $Task1Name -Trigger $Trigger1 -Action $Action1 -Settings $Settings -Description "Runs AuthiChain autonomous health check, offer drift check, and test verification daily." -Force
    Write-Host "[OK] Task '$Task1Name' successfully registered for 8:00 AM daily." -ForegroundColor Green
} catch {
    Write-Host "[WARN] Administrator elevation required to register Scheduled Tasks into system store: $($_.Exception.Message)" -ForegroundColor Yellow
}

Write-Host "`nTasks can be inspected or edited via Windows Task Scheduler (taskschd.msc)." -ForegroundColor Cyan
