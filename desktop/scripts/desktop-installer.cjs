"use strict";

// Compile the desktop app with Inno Setup.
//
// electron-builder only unpacks the app (`--win dir`); the installer format is
// Inno for both products, so install, silent update and uninstall behave
// identically for the gateway and the window app, and the updater keeps
// downloading `OriginRouter-Desktop-Setup-<version>.exe` (x64) or
// `OriginRouter-Desktop-Setup-<version>-win-arm64.exe` (arm64) from the
// release.
//
// Target architecture: --arch=<arch> on the command line wins, then
// OR_ARCH (set per CI matrix leg by scripts/build-display-version.cjs),
// then this process's own arch. electron-builder unpacks x64 to
// dist/win-unpacked and arm64 to dist/win-arm64-unpacked.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const archArg = process.argv.find((a) => a.startsWith("--arch="));
const arch = String((archArg ? archArg.split("=")[1] : "") || process.env.OR_ARCH || "").trim().toLowerCase()
  || (process.arch === "arm64" ? "arm64" : "x64");
if (arch !== "x64" && arch !== "arm64") {
  console.error(`unknown arch "${arch}" - expected x64 or arm64 (pass --arch= or set OR_ARCH).`);
  process.exit(1);
}

const pkg = require("../package.json");
const repoRoot = path.resolve(__dirname, "..", "..");
const script = path.join(repoRoot, "installer", "origin-router-desktop.iss");
const preferredUnpacked = path.join(__dirname, "..", "dist", arch === "arm64" ? "win-arm64-unpacked" : "win-unpacked");
const alternateUnpacked = path.join(__dirname, "..", "dist", arch === "arm64" ? "win-unpacked" : "win-arm64-unpacked");
const unpacked = fs.existsSync(path.join(preferredUnpacked, "OriginRouter Desktop.exe"))
  ? preferredUnpacked
  : alternateUnpacked;

const candidates = [
  process.env.ISCC_PATH,
  "C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe",
  "C:\\Program Files\\Inno Setup 6\\ISCC.exe",
  path.join(process.env.LOCALAPPDATA || "", "Programs", "Inno Setup 6", "ISCC.exe"),
].filter(Boolean);

const iscc = candidates.find((file) => fs.existsSync(file));
if (!iscc) {
  console.error("Inno Setup compiler (ISCC.exe) not found. Set ISCC_PATH or install Inno Setup 6.");
  process.exit(1);
}

if (!fs.existsSync(path.join(unpacked, "OriginRouter Desktop.exe"))) {
  console.error(`Missing OriginRouter Desktop.exe in ${preferredUnpacked} (and ${alternateUnpacked}) - run electron-builder --win dir ${arch === "arm64" ? "--arm64" : "--x64"} first.`);
  process.exit(1);
}
if (unpacked !== preferredUnpacked) {
  console.warn(`[desktop-installer] no ${arch} unpacked build found; compiling the other architecture's tree from ${unpacked} instead.`);
}

// electron-builder needs strict semver in package.json, but a release can use
// a shorter display version (0.6 rather than 0.6.0). The installer, its file
// name and the Windows version info follow the display version when set.
const displayVersion = String(process.env.OR_DISPLAY_VERSION || "").trim() || pkg.version;
// Always pass the resolved unpacked dir: in the fallback case above it is
// the other architecture's tree, which the .iss default SourceDir (keyed by
// /DArch) would not point at.
const result = spawnSync(iscc, [script, `/DAppVersion=${displayVersion}`, `/DArch=${arch}`, `/DSourceDir=${unpacked}`], {
  stdio: "inherit",
  cwd: repoRoot,
});
process.exit(result.status === 0 ? 0 : 1);
