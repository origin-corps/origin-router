#!/usr/bin/env pwsh
# Build the Windows installer locally.
#   1. packages cli/app into dist/win
#   2. compiles installer/origin-router.iss with Inno Setup 6
param(
  # Deliberately not a literal: a hardcoded default is a version that drifts, and a
  # mislabelled build is an update that the installed app will never offer. Pass
  # -Version to override (CI names the installer after the tag instead).
  [string]$Version = "",
  # Target architecture of the installer. x64 keeps the legacy asset name
  # (OriginRouter-Setup-<v>.exe); arm64 produces
  # OriginRouter-Setup-<v>-win-arm64.exe. Build the package on a matching
  # runner so any native dependency is built for the same architecture.
  [ValidateSet("x64", "arm64")]
  [string]$Arch = "x64"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not $Version) {
  $Version = (Get-Content package.json -Raw | ConvertFrom-Json).version
  if (-not $Version) { throw "Could not read a version from package.json and none was passed." }
  Write-Host "Version taken from package.json: $Version" -ForegroundColor Cyan
}

if (-not (Test-Path "cli\app")) {
  throw "cli/app is missing. Run `npm run build` inside cli/ first."
}

node scripts/package-cli.mjs --platform=win --arch=$Arch
if ($LASTEXITCODE -ne 0) { throw "packaging failed with exit code $LASTEXITCODE" }

$iscc = @(
  # ${env:...} is required: "$env:ProgramFiles(x86)" expands to "C:\Program Files(x86)"
  # (the parentheses are literal text), so the lookup always missed a real install.
  "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
  "${env:ProgramFiles}\Inno Setup 6\ISCC.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $iscc) {
  throw "Inno Setup 6 not found. Install it from https://jrsoftware.org/isdl.php"
}

& $iscc "installer\origin-router.iss" "/DAppVersion=$Version" "/DArch=$Arch"
if ($LASTEXITCODE -ne 0) { throw "Inno Setup failed with exit code $LASTEXITCODE" }
$installerName = if ($Arch -eq "arm64") { "OriginRouter-Setup-$Version-win-arm64.exe" } else { "OriginRouter-Setup-$Version.exe" }
Write-Host "Installer written to dist\installer\$installerName" -ForegroundColor Green
