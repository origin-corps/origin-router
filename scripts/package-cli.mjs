#!/usr/bin/env node
/**
 * Package the built CLI into a portable folder per platform.
 *
 *   node scripts/package-cli.mjs --platform win
 *
 * CI runs this on windows/macos/ubuntu after `npm run build` in cli/, so each
 * runner only ever packages its own platform (no cross-compilation tricks).
 * Output: dist/<platform>/  with `originrouter.cmd` (win) or `originrouter` shim.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

// Node's recursive copy walks an npm tree one file at a time and hits Windows'
// 260-character path limit on deep dependency folders - which is what killed the
// CI windows job silently after 20 minutes. robocopy takes long paths, copies
// multithreaded and ships with every Windows install, so on win32 the big trees go
// through it; anything else (or a machine without it) keeps cpSync.
function copyTree(src, dest) {
  const robocopy = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "Robocopy.exe");
  const startedAt = Date.now();

  // Node's own copy is the fast path. Measured on the Windows runner: 22
  // minutes for this tree with fs.cpSync, and 118 minutes with robocopy for
  // the same tree - robocopy is five times slower here. It also fails on
  // paths past the 260-character limit, which is why the workflow runs the
  // copy from a substituted drive: W:\cli\app is short enough for every file
  // in it.
  if (process.platform === "win32") {
    try {
      fs.cpSync(src, dest, { recursive: true, force: true, verbatimSymlinks: true });
      console.log(`copied ${src} -> ${dest} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
      return undefined;
    } catch (error) {
      console.log(`node copy failed (${error.code || error.message}) - falling back to robocopy`);
    }
  } else {
    fs.cpSync(src, dest, { recursive: true, force: true, verbatimSymlinks: true });
    console.log(`copied ${src} -> ${dest} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
    return undefined;
  }

  const result = spawnSync(
    robocopy,
    // /COPY:DT and /DCOPY:T skip the attribute and directory-timestamp work:
    // every extra metadata operation per file is another chance for the
    // filesystem filter driver to sit on the file.
    [src, dest, "/E", "/COPY:DT", "/DCOPY:T", "/R:1", "/W:1", "/NFL", "/NDL", "/NJH", "/NJS", "/NP", "/MT:16"],
    { encoding: "utf8" }
  );
  // robocopy reports results in the exit code: 0-7 is success (1 = files copied),
  // 8 and above is a real failure.
  if (result.status >= 8) {
    throw new Error(`robocopy ${src} -> ${dest} failed with code ${result.status}:\n${result.stdout || result.stderr}`);
  }
  console.log(`copied ${src} -> ${dest} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  return undefined;
}

// The work drive is the one that runs out of space, and a copy that is slow
// because of it looks exactly like a copy that is hung. Print the free space
// around every tree so the next failure is diagnosable from the log.
function reportFreeSpace(label) {
  if (process.platform !== "win32") return;
  try {
    const result = spawnSync("wmic", ["logicaldisk", "get", "caption,freespace"], { encoding: "utf8" });
    if (result.status === 0) {
      console.log(`[disk] ${label}: ${result.stdout.trim().split(/\r?\n/).slice(1).join(" | ").trim()}`);
    }
  } catch {
    // wmic is deprecated on newer images; the label is enough.
  }
}

const platformArg = process.argv.find((a) => a.startsWith("--platform="));
const platform = platformArg ? platformArg.split("=")[1] : process.platform.replace("win32", "win").replace("darwin", "mac");
// Target architecture of the package. CI runs this on a runner matching the
// asset being built (windows-11-arm for win-arm64, ubuntu-24.04-arm for
// linux-arm64, macos-latest is arm64 today), so the default is this
// process's own arch; --arch only makes the label explicit (and recorded in
// install.json) for cross-checks. aarch64 is accepted as an alias of arm64.
const archArg = process.argv.find((a) => a.startsWith("--arch="));
const archRaw = (archArg ? archArg.split("=")[1] : process.arch).toLowerCase();
const arch = archRaw === "aarch64" ? "arm64" : archRaw;
if (!["x64", "arm64", "ia32"].includes(arch)) {
  console.error(`unknown --arch value "${archRaw}" - expected x64, arm64 or ia32.`);
  process.exit(1);
}
// The Windows job installs the runtime dependencies into the packaged folder
// with `npm ci --omit=dev` instead of copying them. Copying a dependency
// tree is the one step that reliably ran the Windows job out of storage, and
// npm does the same work faster, with the lockfile's exact versions, and
// without the dev dependencies.
const skipDeps = process.argv.includes("--skip-deps");
const outDir = path.resolve("dist", platform);
const cliApp = path.resolve("cli", "app");

if (!fs.existsSync(cliApp)) {
  console.error("cli/app is missing — run `npm run build` inside cli/ first.");
  process.exit(1);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
reportFreeSpace("before packaging");
copyTree(cliApp, path.join(outDir, "app"));
fs.cpSync(path.resolve("cli", "cli.js"), path.join(outDir, "cli.js"));
copyTree(path.resolve("cli", "src"), path.join(outDir, "src"));
copyTree(path.resolve("cli", "hooks"), path.join(outDir, "hooks"));
if (skipDeps) {
  console.log("skipped the dependency tree - the job installs it with npm ci");
} else {
  copyTree(path.resolve("cli", "node_modules"), path.join(outDir, "node_modules"));
}
reportFreeSpace("after packaging");

const pkg = JSON.parse(fs.readFileSync(path.resolve("cli", "package.json"), "utf8"));
fs.writeFileSync(path.join(outDir, "package.json"), JSON.stringify({ ...pkg, bin: { originrouter: "./cli.js", or: "./cli.js" } }, null, 2));
// The portable folder is not an installed product: it has no uninstaller and
// no autostart, so the launcher treats it as portable - it asks once whether
// to live in the system tray, and it does not check for installer updates.
// The Windows installer overwrites this marker with mode "installer" when it
// copies the folder into Program Files.
fs.writeFileSync(path.join(outDir, "install.json"), JSON.stringify({
  mode: "portable",
  name: pkg.name,
  version: pkg.version,
  arch,
  updateRepo: "origin-corps/origin-router",
}, null, 2));

if (platform === "win") {
  fs.writeFileSync(path.join(outDir, "originrouter.cmd"), "@echo off\r\nnode \"%~dp0cli.js\" %*\r\n");
  fs.writeFileSync(path.join(outDir, "or.cmd"), "@echo off\r\nnode \"%~dp0cli.js\" %*\r\n");
} else {
  const shim = "#!/bin/sh\nexec node \"$(dirname \"$0\")/cli.js\" \"$@\"\n";
  fs.writeFileSync(path.join(outDir, "originrouter"), shim, { mode: 0o755 });
}

console.log(`packaged ${platform}/${arch} -> ${outDir}`);
