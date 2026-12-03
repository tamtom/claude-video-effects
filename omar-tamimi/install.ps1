# Install the 5 commands by Omar Altamimi for Claude Code on Windows:
# /orbit, /text-behind, /lock-in, /freeze-frame, and /change-background.
#
#   powershell -ExecutionPolicy Bypass -File "$HOME\.claude\skills\effects\omar-tamimi\install.ps1"
#
# The script:
#   1. checks Node.js 20.19 or later, ffmpeg, and uv, and installs the missing ones with winget
#   2. installs the engine packages (npm ci)
#   3. downloads the models and the Remotion browser, and builds the effects bundle
#   4. links the 5 skill folders into ~\.claude\skills\ (a directory junction, or a copy)
#   5. runs a self-test. The last line is READY.
# You can run it again at any time. It replaces only its own links and copies.
# Status: not tested on Windows yet.

$ErrorActionPreference = 'Stop'

$Here = $PSScriptRoot
$Engine = Join-Path $Here 'engine'
$SkillsDir = if ($env:CLAUDE_SKILLS_DIR) { $env:CLAUDE_SKILLS_DIR } else { Join-Path $HOME '.claude\skills' }
$Commands = @('orbit', 'text-behind', 'lock-in', 'freeze-frame', 'change-background')

function Say([string]$Message) { Write-Host "install: $Message" }
function Fail([string]$Message) {
  Write-Host "install: ERROR: $Message" -ForegroundColor Red
  exit 1
}

# Read the PATH again after an install, so the new tools are found.
function Update-PathFromSystem {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user"
}

function Test-Command([string]$Name) {
  return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Install-WithWinget([string]$Id) {
  if (-not (Test-Command 'winget')) {
    Fail "winget is not available. Install 'App Installer' from the Microsoft Store, then run this script again."
  }
  Say "install $Id (winget)"
  winget install --id $Id --exact --silent --accept-source-agreements --accept-package-agreements
  if ($LASTEXITCODE -ne 0) { Say "winget returned $LASTEXITCODE for $Id. The script continues and checks the tool." }
  Update-PathFromSystem
}

# Run a native command. Stop when it fails.
function Invoke-Checked([string]$File, [string[]]$Arguments) {
  & $File @Arguments
  if ($LASTEXITCODE -ne 0) { Fail "$File $($Arguments -join ' ') failed (exit code $LASTEXITCODE)." }
}

function Test-NodeVersion {
  if (-not (Test-Command 'node')) { return $false }
  $parts = (& node -p 'process.versions.node').Trim().Split('.')
  $major = [int]$parts[0]
  $minor = [int]$parts[1]
  return ($major -gt 20) -or (($major -eq 20) -and ($minor -ge 19))
}

# 1. The tools.
if (-not (Test-NodeVersion)) { Install-WithWinget 'OpenJS.NodeJS.LTS' }
if (-not (Test-NodeVersion)) { Fail 'Node.js 20.19 or later is necessary. Open a new terminal and run this script again.' }
Say "node $(& node -v)"

if (-not (Test-Command 'ffmpeg') -or -not (Test-Command 'ffprobe')) { Install-WithWinget 'Gyan.FFmpeg' }
if (-not (Test-Command 'ffmpeg')) { Fail 'ffmpeg is not on the PATH. Open a new terminal and run this script again.' }
# Windows PowerShell 5.1 can stop on any stderr line of a native command. Read
# the ffmpeg lists with "Continue".
$ErrorActionPreference = 'Continue'
$encoders = (& ffmpeg -hide_banner -encoders 2>$null) -join "`n"
$ffmpegVersion = (& ffmpeg -version 2>$null) | Select-Object -First 1
$ErrorActionPreference = 'Stop'
if ($encoders -notmatch 'libvpx-vp9') { Fail 'This ffmpeg has no VP9 encoder (libvpx). Install the full build: winget install Gyan.FFmpeg' }
Say "$ffmpegVersion"

if (-not (Test-Command 'uv')) { Install-WithWinget 'astral-sh.uv' }
if (-not (Test-Command 'uv')) { Fail 'uv is not on the PATH. Open a new terminal and run this script again.' }
Say "$(& uv --version)"

# 2. The engine packages.
Say 'install the engine packages (npm ci)'
Push-Location $Engine
try {
  Invoke-Checked 'npm' @('ci', '--no-audit', '--no-fund', '--loglevel=error')
} finally {
  Pop-Location
}

# 3. The models, the browser, and the bundle.
$Cli = Join-Path $Engine 'bin\fx.mjs'
Invoke-Checked 'node' @($Cli, 'setup')

# 4. The skills: a directory junction for each command. A junction needs no
# admin rights. If it fails, the script copies the folder and writes the engine
# path into it (engine-path.txt), so run.mjs finds the engine.
New-Item -ItemType Directory -Force -Path $SkillsDir | Out-Null
foreach ($c in $Commands) {
  $src = Join-Path $Here "skills\$c"
  $dst = Join-Path $SkillsDir $c
  if (Test-Path -LiteralPath $dst) {
    $item = Get-Item -LiteralPath $dst -Force
    if ($item.LinkType) {
      # rmdir removes the junction only, not the files in the target.
      cmd /c rmdir "$dst" | Out-Null
    } elseif (Test-Path -LiteralPath (Join-Path $dst 'engine-path.txt')) {
      Remove-Item -LiteralPath $dst -Recurse -Force
    } else {
      $backup = "$dst.backup-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
      Say "WARNING: $dst exists and is not from this installer. It moves to $backup"
      Move-Item -LiteralPath $dst -Destination $backup
    }
  }
  try {
    New-Item -ItemType Junction -Path $dst -Target $src | Out-Null
    Say "linked /$c -> $src"
  } catch {
    Copy-Item -LiteralPath $src -Destination $dst -Recurse
    [IO.File]::WriteAllText((Join-Path $dst 'engine-path.txt'), $Engine)
    Say "copied /$c -> $dst (a junction was not possible). Run this script again after an update."
  }
}

# 5. The self-test.
Invoke-Checked 'node' @($Cli, 'selftest')
Say 'Restart Claude Code. Then type /orbit, /text-behind, /lock-in, /freeze-frame, or /change-background.'
