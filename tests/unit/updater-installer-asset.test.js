// Silent updater installer selection — one asset per architecture.
//
// The release carries the gateway installer twice: the legacy x64 name
// (OriginRouter-Setup-<v>.exe) and the arm64 name
// (OriginRouter-Setup-<v>-win-arm64.exe). The updater must hand an x64
// install the x64 build (the arm64 installer's ArchitecturesAllowed=arm64
// gate would reject x64 Windows outright), an arm64 install its native
// build, and an arm64 install on an old release the legacy build (Windows
// runs it emulated) rather than nothing.
import { describe, it, expect, beforeAll } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
let pickInstallerAsset;

beforeAll(() => {
  // updater.js resolves its update directory from DATA_DIR at module load;
  // point it at a scratch dir so requiring it touches nothing real. The
  // status server only listens when the file runs as the main module, so
  // requiring it here binds no port.
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "or-updater-test-"));
  ({ pickInstallerAsset } = require("../../src/lib/updater/updater.js"));
});

const asset = (name) => ({ name, browser_download_url: `https://example.invalid/${name}` });
const LEGACY = asset("OriginRouter-Setup-0.7.exe");
const ARM64 = asset("OriginRouter-Setup-0.7-win-arm64.exe");
const DESKTOP = asset("OriginRouter-Desktop-Setup-0.7.exe");
const TARBALL = asset("origin-router-0.7.tgz");

describe("updater installer asset selection", () => {
  it("hands an x64 install the legacy x64 installer, never the arm64 one", () => {
    expect(pickInstallerAsset([ARM64, LEGACY], "x64")).toBe(LEGACY);
    expect(pickInstallerAsset([LEGACY, ARM64], "x64")).toBe(LEGACY);
  });

  it("hands an arm64 install the native arm64 installer", () => {
    expect(pickInstallerAsset([LEGACY, ARM64], "arm64")).toBe(ARM64);
    expect(pickInstallerAsset([ARM64, LEGACY], "arm64")).toBe(ARM64);
  });

  it("falls back to the legacy (emulated) x64 installer on arm64 for old releases", () => {
    expect(pickInstallerAsset([LEGACY], "arm64")).toBe(LEGACY);
  });

  it("never hands an x64 install the arm64 installer when nothing else exists", () => {
    expect(pickInstallerAsset([ARM64], "x64")).toBeNull();
  });

  it("ignores the desktop installer and other release assets", () => {
    expect(pickInstallerAsset([DESKTOP, TARBALL, LEGACY], "x64")).toBe(LEGACY);
    expect(pickInstallerAsset([DESKTOP, TARBALL], "arm64")).toBeNull();
  });

  it("returns null for a missing or empty asset list", () => {
    expect(pickInstallerAsset(undefined, "x64")).toBeNull();
    expect(pickInstallerAsset(null, "arm64")).toBeNull();
    expect(pickInstallerAsset([], "x64")).toBeNull();
  });
});
