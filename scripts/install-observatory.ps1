# Installs or updates T3 Observatory on a telescope PC. In PowerShell:
#
#   irm https://raw.githubusercontent.com/rbrick/t3l3sc0p3/observatory/scripts/install-observatory.ps1 -OutFile install-observatory.ps1
#   powershell -ExecutionPolicy Bypass -File .\install-observatory.ps1
#
# By default this installs the latest prebuilt release from the fork's GitHub releases as THE
# T3 Code of this user: it takes over the T3 background service and its data in %USERPROFILE%\.t3
# (threads, pairings and links carry over), and `t3 update` keeps it current from then on.
#
# -FromSource keeps the old development setup instead: build the branch here and run it beside an
# official T3 Code, with data in %USERPROFILE%\.t3-observatory on its own port.

param(
  [switch]$FromSource,
  [string]$ReleaseRepository = "rbrick/t3l3sc0p3",
  [string]$InstallDir = (Join-Path $HOME "t3l3sc0p3"),
  [string]$Branch = "observatory",
  [string]$Repository = "https://github.com/rbrick/t3l3sc0p3.git",
  [int]$Port = 3780,
  [string]$AstrocamRepository = "rbrick/astrocam-rtsp",
  [switch]$SkipCameraBuild,
  [switch]$NoAutoStart
)

$ErrorActionPreference = "Stop"

if (-not $FromSource) {
  function Write-ReleaseStep([string]$Message) { Write-Host "`n==> $Message" -ForegroundColor Cyan }
  $headers = @{ "User-Agent" = "t3-observatory-installer" }

  Write-ReleaseStep "Finding the latest release of $ReleaseRepository"
  $release = Invoke-RestMethod "https://api.github.com/repos/$ReleaseRepository/releases/latest" -Headers $headers
  $version = $release.tag_name.Substring(1)

  # Upstream's installer verifies the archive and lays it out where `t3 service install` expects
  # it; pointing it at this fork's release is all that differs.
  Write-ReleaseStep "Installing T3 Observatory $version"
  $upstreamInstaller = Join-Path $env:TEMP "t3-install-$version.ps1"
  Invoke-WebRequest "https://raw.githubusercontent.com/$ReleaseRepository/$($release.tag_name)/scripts/install.ps1" -Headers $headers -OutFile $upstreamInstaller
  $env:T3CODE_VERSION = $version
  $env:T3CODE_RELEASE_BASE_URL = "https://github.com/$ReleaseRepository/releases/download"
  & powershell -NoProfile -ExecutionPolicy Bypass -File $upstreamInstaller
  if ($LASTEXITCODE -ne 0) { throw "Installing $version failed with exit code $LASTEXITCODE" }
  $t3Home = if ($env:T3CODE_HOME) { $env:T3CODE_HOME } else { Join-Path $HOME ".t3" }
  $t3 = Join-Path $t3Home "runtime\versions\$version\t3.exe"

  # A rig set up with -FromSource kept its telescope settings in .t3-observatory; carry them over
  # once, keeping a backup, unless this T3 already has a telescope configured.
  $oldSettings = Join-Path $HOME ".t3-observatory\userdata\settings.json"
  $settingsPath = Join-Path $t3Home "userdata\settings.json"
  if (Test-Path $oldSettings) {
    $old = Get-Content $oldSettings -Raw | ConvertFrom-Json
    $current = if (Test-Path $settingsPath) { Get-Content $settingsPath -Raw | ConvertFrom-Json } else { [pscustomobject]@{} }
    $configured = $current.PSObject.Properties["observatory"] -and $current.observatory.provider -and $current.observatory.provider -ne "none"
    if ($old.PSObject.Properties["observatory"] -and -not $configured) {
      Write-ReleaseStep "Carrying telescope settings over from .t3-observatory"
      if (Test-Path $settingsPath) { Copy-Item $settingsPath "$settingsPath.before-observatory" -Force }
      $current | Add-Member -NotePropertyName observatory -NotePropertyValue $old.observatory -Force
      New-Item -ItemType Directory -Force -Path (Split-Path $settingsPath) | Out-Null
      [System.IO.File]::WriteAllText($settingsPath, ($current | ConvertTo-Json -Depth 64), (New-Object System.Text.UTF8Encoding $false))
    }
  }

  # The source-built server ran as its own task; retire it so only the service serves the rig.
  if (Get-ScheduledTask -TaskName "T3 Observatory" -ErrorAction SilentlyContinue) {
    Write-ReleaseStep "Retiring the source-built 'T3 Observatory' task"
    Stop-ScheduledTask -TaskName "T3 Observatory" -ErrorAction SilentlyContinue
    $oldServer = Join-Path $InstallDir "apps\server\dist\bin.mjs"
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine.Contains($oldServer) } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Unregister-ScheduledTask -TaskName "T3 Observatory" -Confirm:$false
  }

  # The service runs hidden, restarts itself, and keeps its port and LAN choice from service.env.
  Write-ReleaseStep "Running T3 Observatory as this user's T3 Code service"
  & $t3 service install
  if ($LASTEXITCODE -ne 0) { throw "t3 service install failed with exit code $LASTEXITCODE" }

  Write-Host @"

Done: T3 Observatory $version is this PC's T3 Code service.
  - Devices already paired with this PC keep working; it now has the telescope features.
  - Update later with: t3 update   (or run this script again)
  - Go back to official T3 Code: install it from https://t3.codes, then run 't3 service install --allow-downgrade'.
"@ -ForegroundColor Green
  exit 0
}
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
# Stopping the task ends only its cmd.exe; the node server it started survives, so stop that too,
# matched by this install's own server path. Its pier camera server goes with it below.
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
$ServerScript = Join-Path $InstallDir "apps\server\dist\bin.mjs"
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine.Contains($ServerScript) } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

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

Write-Step "Installing the pier camera server (astrocam-rtsp)"
$CameraDir = Join-Path $InstallDir "tools\astrocam-rtsp"
$CameraExe = Join-Path $CameraDir "astrocam-rtsp.exe"
New-Item -ItemType Directory -Force -Path $CameraDir | Out-Null
# Windows cannot replace a running exe; stop only the bundled copy, matched by its full path.
Get-Process -Name "astrocam-rtsp" -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -eq $CameraExe } | Stop-Process -Force
$release = $null
try {
  $release = Invoke-RestMethod "https://api.github.com/repos/$AstrocamRepository/releases/latest" -Headers @{ "User-Agent" = "t3-observatory-installer" }
} catch {}
$asset = $release.assets | Where-Object { $_.name -like "*.exe" -and $_.name -match "windows|win64|x86_64|x64" } | Select-Object -First 1
if ($null -ne $asset) {
  Invoke-WebRequest $asset.browser_download_url -OutFile $CameraExe
} elseif ($SkipCameraBuild) {
  Write-Host "No astrocam-rtsp release found; skipped building it (-SkipCameraBuild)." -ForegroundColor Yellow
} else {
  # No published binary: build from source. OpenH264 is compiled from C++, so this needs the
  # MSVC build tools (a large one-time download) as well as Rust.
  if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    Invoke-Checked winget @("install", "--id", "Rustlang.Rustup", "-e", "--silent", "--accept-package-agreements", "--accept-source-agreements")
    $env:Path = "$(Join-Path $HOME '.cargo\bin');$env:Path"
  }
  $vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
  $hasMsvc = (Test-Path $vswhere) -and (& $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath)
  if (-not $hasMsvc) {
    Invoke-Checked winget @("install", "--id", "Microsoft.VisualStudio.2022.BuildTools", "-e", "--silent", "--accept-package-agreements", "--accept-source-agreements",
      "--override", "--wait --quiet --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended")
  }
  Invoke-Checked rustup @("default", "stable-msvc")
  Invoke-Checked cargo @("install", "--locked", "--git", "https://github.com/$AstrocamRepository", "--root", $CameraDir)
  Move-Item -Force (Join-Path $CameraDir "bin\astrocam-rtsp.exe") $CameraExe
}

# NINA ships ZWO's camera SDK; next to the exe, Windows loads it without a configured SDK path.
$asiSdk = Get-ChildItem -Path @($env:ProgramFiles, ${env:ProgramFiles(x86)}) -Filter "ASICamera2.dll" -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match "N\.I\.N\.A" -and $_.FullName -notmatch "x86" } | Select-Object -First 1
$bundledSdk = Join-Path $CameraDir "ASICamera2.dll"
if ($null -ne $asiSdk) {
  # Skip an unchanged copy: a camera server started outside T3 may still hold it open.
  $same = (Test-Path $bundledSdk) -and
    (Get-FileHash $bundledSdk).Hash -eq (Get-FileHash $asiSdk.FullName).Hash
  if (-not $same) { Copy-Item -Force $asiSdk.FullName $bundledSdk }
} else {
  Write-Host "ZWO's ASICamera2.dll was not found in NINA's folder; set 'Camera SDK location' in T3 for a ZWO pier camera." -ForegroundColor Yellow
}

$Server = Join-Path $InstallDir "apps\server\dist\bin.mjs"
$Launcher = Join-Path $InstallDir "start-observatory.cmd"
Write-Step "Writing $Launcher"
# --lan lets your other computers, phone and tailnet reach this rig; pairing still gates access.
# The bundled astrocam-rtsp goes first on PATH so T3's default "astrocam-rtsp" setting finds it.
Set-Content -Encoding ascii -Path $Launcher -Value @"
@echo off
set "PATH=$CameraDir;%PATH%"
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
