#!/usr/bin/env node
/**
 * Verify detached Ed25519 release signatures produced by sign-release.mjs.
 *
 *   node scripts/verify-release-signature.mjs [--pubkey=release-signing.pub] <asset> [...]
 *
 * Exit code is non-zero if any asset fails verification or has no .sig.
 */
import fs from "node:fs";
import crypto from "node:crypto";

const pubkeyArg = process.argv.find((a) => a.startsWith("--pubkey="));
const pubkeyPath = pubkeyArg ? pubkeyArg.split("=")[1] : "release-signing.pub";
const key = crypto.createPublicKey(fs.readFileSync(pubkeyPath, "utf8"));

const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (files.length === 0) {
  console.error("usage: node scripts/verify-release-signature.mjs [--pubkey=<file>] <asset> [...]");
  process.exit(1);
}

let failures = 0;
for (const file of files) {
  const sigPath = `${file}.sig`;
  if (!fs.existsSync(sigPath)) {
    console.error(`FAIL ${file}: no signature file (${sigPath})`);
    failures += 1;
    continue;
  }
  const signature = Buffer.from(fs.readFileSync(sigPath, "utf8").trim(), "base64");
  const ok = crypto.verify(null, fs.readFileSync(file), key, signature);
  console.log(`${ok ? "PASS" : "FAIL"} ${file}`);
  if (!ok) failures += 1;
}
process.exit(failures === 0 ? 0 : 1);
