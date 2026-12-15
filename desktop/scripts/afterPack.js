"use strict";

// electron-builder is configured with signAndEditExecutable=false so the build
// does not need the winCodeSign symlink step. That also skips the normal icon
// embedding, which is why the installed app kept the default Electron icon.
// This hook runs after packing and before NSIS, so the EXE inside the installer
// (and therefore the shortcut/taskbar icon) carries the Origin mark.
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

// electron-builder's afterPack context carries the target arch as a number
// (1 = ia32, 3 = x64, 4 = arm64); fall back to the output directory name,
// which is win-unpacked for x64 and win-arm64-unpacked for arm64.
function targetArch(context) {
  if (context.arch === 4) return "arm64";
  if (context.arch === 3) return "x64";
  const outDir = String(context.appOutDir || "");
  if (outDir.includes("arm64")) return "arm64";
  return "x64";
}

function findRcedit(arch) {
  const explicit = process.env.RCEDIT_PATH;
  if (explicit && fs.existsSync(explicit)) return explicit;

  // The hermetic source: the `rcedit` devDependency ships the same binary
  // per-platform, so CI (fresh runner, empty electron-builder cache) always
  // finds it. Prefer the rcedit built for the target architecture when the
  // package ships one; the x64 binary still edits an arm64 exe (and runs
  // under emulation on an arm64 runner), so it stays the fallback. The
  // electron-builder cache below is only a local-build fallback.
  const binDir = path.join(__dirname, "..", "node_modules", "rcedit", "bin");
  const names = arch === "arm64"
    ? ["rcedit-arm64.exe", "rcedit-x64.exe"]
    : ["rcedit-x64.exe"];
  for (const name of names) {
    const bundled = path.join(binDir, name);
    if (fs.existsSync(bundled)) return bundled;
  }

  const cache = path.join(process.env.LOCALAPPDATA || "", "electron-builder", "Cache", "winCodeSign");
  try {
    for (const entry of fs.readdirSync(cache)) {
      for (const name of names) {
        const candidate = path.join(cache, entry, name);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  } catch {}
  return null;
}

// Locate signtool.exe from the Windows SDK installs (the hosted runners do
// not reliably put it on PATH). Newest SDK wins; plain "signtool" is the
// last resort.
function findSigntool() {
  const explicit = process.env.SIGNTOOL_PATH;
  if (explicit && fs.existsSync(explicit)) return explicit;
  const kitsRoot = "C:\\Program Files (x86)\\Windows Kits\\10\\bin";
  try {
    const builds = fs.readdirSync(kitsRoot)
      .filter((entry) => /^10\.0\./.test(entry))
      .sort()
      .reverse();
    for (const build of builds) {
      const candidate = path.join(kitsRoot, build, "x64", "signtool.exe");
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {}
  return "signtool";
}

// Optional Authenticode signing, release CI only. When OR_CODESIGN_PFX
// points at a trusted-CA code-signing certificate (PFX), sign the app exe
// here — after rcedit has finished editing it, because any later change
// invalidates the signature — so the installed exe itself is signed, not
// just the Inno installer around it. Without the env vars this is a no-op
// and local builds stay unsigned. A self-signed cert would embed a
// signature Windows still distrusts; Smart App Control needs a chain to a
// trusted root, which is why the certificate comes from a GitHub secret
// (WINDOWS_CODESIGN_PFX) that only a CA-issued cert should ever fill.
function signWithAuthenticode(exePath) {
  const pfx = process.env.OR_CODESIGN_PFX;
  if (!pfx) return;
  const signtool = findSigntool();
  const timestampUrl = process.env.OR_CODESIGN_TIMESTAMP || "http://timestamp.digicert.com";
  const args = ["sign", "/fd", "SHA256", "/f", pfx];
  if (process.env.OR_CODESIGN_PASSWORD) args.push("/p", process.env.OR_CODESIGN_PASSWORD);
  args.push("/tr", timestampUrl, "/td", "SHA256", exePath);
  execFileSync(signtool, args, { windowsHide: true, stdio: "inherit" });
  console.log(`[afterPack] Authenticode-signed ${path.basename(exePath)}`);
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

  const arch = targetArch(context);
  const rcedit = findRcedit(arch);
  if (!rcedit) {
    // Fail the build instead of silently shipping the default Electron
    // icon — that silent skip is exactly how CI assets ended up branded
    // with Electron's logo instead of the Origin mark.
    throw new Error(
      `[afterPack] no rcedit binary for ${arch} found (checked RCEDIT_PATH, the rcedit devDependency and the electron-builder cache); refusing to ship an exe with the default Electron icon. Run \`npm install --prefix desktop\` first.`,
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
    "--set-version-string", "CompanyName", "Origin Corps",
    "--set-version-string", "LegalCopyright", "Origin Corps",
  ], { windowsHide: true, stdio: "inherit" });
  console.log(`[afterPack] embedded Origin icon into ${exeName}`);

  // Must run after every edit above (icon + version strings): Authenticode
  // signs the final bytes, so rcedit after this would silently break it.
  signWithAuthenticode(exePath);
};
