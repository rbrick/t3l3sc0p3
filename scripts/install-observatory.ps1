# Installs or updates the T3 Observatory build on a telescope PC. In PowerShell:
#
#   irm https://raw.githubusercontent.com/rbrick/t3l3sc0p3/observatory/scripts/install-observatory.ps1 -OutFile install-observatory.ps1
#   powershell -ExecutionPolicy Bypass -File .\install-observatory.ps1
#
# Run it again to update. Data lives in %USERPROFILE%\.t3-observatory and the server listens on
# its own port, so an official T3 Code install on the same PC is left alone.

param(
  [string]$InstallDir = (Join-Path $HOME "t3l3sc0p3"),
  [string]$Branch = "observatory",
  [string]$Repository = "https://github.com/rbrick/t3l3sc0p3.git",
  [int]$Port = 3780,
  [switch]$NoAutoStart
)

$ErrorActionPreference = "Stop"
$DataDir = Join-Path $HOME ".t3-observatory"
$VitePlusBin = Join-Path $env:LOCALAPPDATA "vite-plus\bin"
$TaskName = "T3 Observatory"

function Write-Step([string]$Message) { Write-Host "`n==> $Message" -ForegroundColor Cyan }

function Update-SessionPath {
  $machine = [Environment]::GetEnvironmentVariable("Path", "Machine")
  $user = [Environment]::GetEnvironmentVariable("Path", "User")
  $env:Path = "$VitePlusBin;$machine;$user"
}

function Invoke-Checked([string]$File, [string[]]$Arguments) {
  & $File @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$File $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
}

Write-Step "Checking Git"
Update-SessionPath
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Invoke-Checked winget @("install", "--id", "Git.Git", "-e", "--silent", "--accept-package-agreements", "--accept-source-agreements")
  Update-SessionPath
}

Write-Step "Checking Vite+ (provides Node and the vp command)"
if (-not (Get-Command vp -ErrorAction SilentlyContinue)) {
  Invoke-RestMethod https://vite.plus/ps1 | Invoke-Expression
  Update-SessionPath
}
$Node = Join-Path $VitePlusBin "node.exe"
if (-not (Test-Path $Node)) { $Node = (Get-Command node).Source }

Write-Step "Fetching $Branch into $InstallDir"
if (Test-Path (Join-Path $InstallDir ".git")) {
  Invoke-Checked git @("-C", $InstallDir, "fetch", "origin", $Branch)
  Invoke-Checked git @("-C", $InstallDir, "checkout", $Branch)
  Invoke-Checked git @("-C", $InstallDir, "merge", "--ff-only", "origin/$Branch")
} else {
  Invoke-Checked git @("clone", "-c", "core.longpaths=true", "--branch", $Branch, $Repository, $InstallDir)
}

# A running server keeps files in dist open, and Windows will not let the build replace them.
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue

Push-Location $InstallDir
try {
  Write-Step "Installing dependencies"
  Invoke-Checked vp @("i")

  Write-Step "Building the web app and server"
  Invoke-Checked vp @("run", "--filter", "@t3tools/web", "build")
  Invoke-Checked vp @("run", "--filter", "t3", "build")
} finally {
  Pop-Location
}

$Server = Join-Path $InstallDir "apps\server\dist\bin.mjs"
$Launcher = Join-Path $InstallDir "start-observatory.cmd"
Write-Step "Writing $Launcher"
# --lan lets your other computers, phone and tailnet reach this rig; pairing still gates access.
Set-Content -Encoding ascii -Path $Launcher -Value @"
@echo off
"$Node" "$Server" serve --lan --port $Port --base-dir "$DataDir" %*
"@

if ($NoAutoStart) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "Auto-start is off. Start the server with: $Launcher" -ForegroundColor Yellow
  Write-Host "Then, in another window, get a pairing link with the last command below." -ForegroundColor Yellow
} else {
  Write-Step "Starting T3 Observatory now and at every logon (scheduled task '$TaskName')"
  $action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$Launcher`"" -WorkingDirectory $InstallDir
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $TaskName
  Start-Sleep -Seconds 10

  Write-Step "Pairing link for your first device"
  & $Node $Server pair --base-dir $DataDir
}

Write-Host @"

Done.
  - Open the pairing link above on the device you want to control the rig from.
  - In T3: Settings > Devices > Telescope, turn on 'Control with NINA' and click Find.
  - In NINA, install the 'Advanced API' plugin (2.2.6 or newer) from the plugin manager.
  - Another pairing link later: "$Node" "$Server" pair --base-dir "$DataDir"
  - Update: run this script again.
"@ -ForegroundColor Green
