# OriginRouter installer (Windows)
# Usage: irm https://raw.githubusercontent.com/origin-corps/origin-router/main/install.ps1 | iex
#
# Installs the Windows release: OriginRouter-Setup-<version>.exe, verified
# against the .sha256 published next to it. No package registry, no admin
# rights, no Node.js required - the installer bundles what it needs.
#
# Options when you run it from a file (not through the one-liner):
#   -Version <tag>   install a specific release, e.g. v0.5.117
#   -Portable        unzip the portable build instead of running the installer
#   -SkipRun         download and verify only, install nothing

[CmdletBinding()]
param(
  [string]$Version = "",
  [switch]$Portable,
  [switch]$SkipRun
)

$ErrorActionPreference = "Stop"
$Repo = "origin-corps/origin-router"
$Headers = @{ "User-Agent" = "OriginRouter-Installer" }

function Write-Step([string]$Message) { Write-Host "==> $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message) { Write-Host "    $Message" -ForegroundColor Green }

function Get-LatestRelease {
  if ($Version) {
    $tag = if ($Version.StartsWith("v")) { $Version } else { "v$Version" }
    return Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/tags/$tag" -Headers $Headers
  }
  return Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers $Headers
}

function Get-VerifiedFile {
  param(
    [object]$Asset,
    [object[]]$Assets
  )
  # Download the asset and check it against the checksum the release ships.
  $work = Join-Path $env:TEMP "originrouter-$($Asset.name)"
  if (Test-Path $work) { Remove-Item -Recurse -Force $work }
  New-Item -ItemType Directory -Force -Path (Split-Path $work) | Out-Null
  $file = Join-Path (Split-Path $work) $Asset.name

  Write-Step "Downloading $($Asset.name)"
  $progress = $ProgressPreference
  $ProgressPreference = "SilentlyContinue"
  try {
    Invoke-WebRequest -Uri $Asset.browser_download_url -OutFile $file -UseBasicParsing
  } finally {
    $ProgressPreference = $progress
  }

  $shaAsset = $Assets | Where-Object { $_.name -eq "$($Asset.name).sha256" } | Select-Object -First 1
  if ($shaAsset) {
    Write-Step "Verifying the checksum"
    $expected = ((Invoke-RestMethod -Uri $shaAsset.browser_download_url -Headers $Headers) -split "\s+")[0].Trim().ToLower()
    $actual = (Get-FileHash -Path $file -Algorithm SHA256).Hash.ToLower()
    if (-not $expected -or $expected -ne $actual) {
      throw "The checksum does not match - the download was damaged. Nothing was installed."
    }
    Write-Ok "SHA256 matches"
  } else {
    Write-Host "    No checksum published for this asset - continuing anyway" -ForegroundColor Yellow
  }

  return $file
}

# ── portable: no installer, just the folder ─────────────────────────────────
if ($Portable) {
  Write-Step "Looking for the latest release"
  $release = Get-LatestRelease
  $version = $release.tag_name -replace "^v", ""
  $assets = @($release.assets)
  $asset = $assets | Where-Object { $_.name -eq "OriginRouter-win-portable.zip" } | Select-Object -First 1
  if (-not $asset) { throw "The release $version has no OriginRouter-win-portable.zip." }

  if ($SkipRun) { Write-Ok "Ready to download $($asset.name)"; return }

  $file = Get-VerifiedFile -Asset $asset -Assets $assets
  $target = Join-Path $env:LOCALAPPDATA "Programs\OriginRouter"
  Write-Step "Unpacking into $target"
  if (Test-Path $target) { Remove-Item -Recurse -Force $target }
  Expand-Archive -Path $file -DestinationPath $target -Force
  $launcher = Get-ChildItem -Path $target -Filter "originrouter.cmd" -Recurse | Select-Object -First 1
  if (-not $launcher) { throw "The portable build has no originrouter.cmd." }
  Write-Ok "Installed"
  Write-Host ""
  Write-Host "Start it with: `"$($launcher.FullName)`"" -ForegroundColor Green
  Write-Host "Dashboard: http://localhost:20128/dashboard" -ForegroundColor Green
  return
}

# ── the release installer: always there, needs no registry and no admin rights ─
Write-Step "Looking for the latest release"
$release = Get-LatestRelease
$version = $release.tag_name -replace "^v", ""
$assets = @($release.assets)
$asset = $assets | Where-Object { $_.name -eq "OriginRouter-Setup-$version.exe" } | Select-Object -First 1
if (-not $asset) {
  throw "The release $version has no OriginRouter-Setup-$version.exe."
}

if ($SkipRun) { Write-Ok "Ready to download $($asset.name)"; return }

$file = Get-VerifiedFile -Asset $asset -Assets $assets

Write-Step "Running the installer"
# MERGETASKS keeps the installer at its lowest privileges and still selects the
# startup entry, so the gateway is up before the first tool call - the same
# thing the graphical installer does.
$process = Start-Process -FilePath $file -ArgumentList "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/SP-", "/MERGETASKS=autostart" -Wait -PassThru
if ($process.ExitCode -ne 0) {
  throw "The installer exited with code $($process.ExitCode)."
}

Write-Host ""
Write-Host "Done. Start it with:" -ForegroundColor Green
Write-Host "  originrouter"
Write-Host "Dashboard: http://localhost:20128/dashboard"
Write-Host "Your keys and settings live in $env:USERPROFILE\.or" -ForegroundColor DarkGray
