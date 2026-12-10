"use strict";

// electron-builder is configured with signAndEditExecutable=false so the build
// does not need the winCodeSign symlink step. That also skips the normal icon
// embedding, which is why the installed app kept the default Electron icon.
// This hook runs after packing and before NSIS, so the EXE inside the installer
// (and therefore the shortcut/taskbar icon) carries the Origin mark.
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

function findRcedit() {
  const explicit = process.env.RCEDIT_PATH;
  if (explicit && fs.existsSync(explicit)) return explicit;

  // The hermetic source: the `rcedit` devDependency ships the same binary
  // per-platform, so CI (fresh runner, empty electron-builder cache) always
  // finds it. The cache below is only a local-build fallback.
  const bundled = path.join(__dirname, "..", "node_modules", "rcedit", "bin", "rcedit-x64.exe");
  if (fs.existsSync(bundled)) return bundled;

  const cache = path.join(process.env.LOCALAPPDATA || "", "electron-builder", "Cache", "winCodeSign");
  try {
    for (const entry of fs.readdirSync(cache)) {
      const candidate = path.join(cache, entry, "rcedit-x64.exe");
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {}
  return null;
}

module.exports = async function afterPack(context) {
  // electron-builder exposes the target as electronPlatformName; the
  // packager's platform object does not carry a usable name in every
  // version, and guessing wrong here silently shipped the default icon.
  const platformName = context.electronPlatformName || context.packager?.platform?.name;
  if (platformName && platformName !== "win32") return;

  const exeName = `${context.packager.appInfo.productFilename}.exe`;
  const exePath = path.join(context.appOutDir, exeName);
  if (!fs.existsSync(exePath)) {
    console.warn(`[afterPack] ${exeName} not found; skipping icon embedding`);
    return;
  }

  const rcedit = findRcedit();
  if (!rcedit) {
    // Fail the build instead of silently shipping the default Electron
    // icon — that silent skip is exactly how CI assets ended up branded
    // with Electron's logo instead of the Origin mark.
    throw new Error(
      "[afterPack] rcedit-x64.exe not found (checked RCEDIT_PATH, the rcedit devDependency and the electron-builder cache); refusing to ship an exe with the default Electron icon. Run `npm install --prefix desktop` first.",
    );
  }

  const icon = path.join(__dirname, "..", "assets", "icon.ico");
  const version = context.packager.appInfo.version || "0.0.0";
  execFileSync(rcedit, [
    exePath,
    "--set-icon", icon,
    "--set-file-version", version,
    "--set-product-version", version,
    "--set-version-string", "ProductName", "OriginRouter Desktop",
    "--set-version-string", "FileDescription", "OriginRouter Desktop",
    "--set-version-string", "CompanyName", "Origin Labs",
    "--set-version-string", "LegalCopyright", "Origin Labs",
  ], { windowsHide: true, stdio: "inherit" });
  console.log(`[afterPack] embedded Origin icon into ${exeName}`);
};
