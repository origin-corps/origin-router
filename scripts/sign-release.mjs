#!/usr/bin/env node
/**
 * Detached Ed25519 signatures for release assets.
 *
 *   node scripts/sign-release.mjs [--key-file=<pem>] <asset> [<asset> ...]
 *
 * The private key comes from --key-file or the RELEASE_SIGNING_KEY
 * environment variable (CI stores it as a GitHub Actions secret; it is never
 * committed). Each asset gets a `<asset>.sig` file next to it containing the
 * base64 Ed25519 signature over the asset's exact bytes.
 *
 * Verify with scripts/verify-release-signature.mjs and the committed public
 * key (release-signing.pub), or with OpenSSL:
 *   openssl pkeyutl -verify -pubin -inkey release-signing.pub -rawin \
 *     -in <asset> -sigfile <asset>.sig
 */
import fs from "node:fs";
import crypto from "node:crypto";

const keyFileArg = process.argv.find((a) => a.startsWith("--key-file="));
let pem = process.env.RELEASE_SIGNING_KEY || "";
if (keyFileArg) {
  pem = fs.readFileSync(keyFileArg.split("=")[1], "utf8");
}
if (!pem.trim()) {
  console.error("no signing key: pass --key-file=<pem> or set RELEASE_SIGNING_KEY");
  process.exit(1);
}

let key;
try {
  key = crypto.createPrivateKey(pem);
} catch (error) {
  console.error(`unusable signing key: ${error.message}`);
  process.exit(1);
}
if (key.asymmetricKeyType !== "ed25519") {
  console.error(`signing key is ${key.asymmetricKeyType}, expected ed25519`);
  process.exit(1);
}

const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (files.length === 0) {
  console.error("usage: node scripts/sign-release.mjs [--key-file=<pem>] <asset> [...]");
  process.exit(1);
}

for (const file of files) {
  const stat = fs.statSync(file);
  if (!stat.isFile()) continue;
  const signature = crypto.sign(null, fs.readFileSync(file), key);
  fs.writeFileSync(`${file}.sig`, `${signature.toString("base64")}\n`);
  console.log(`signed ${file} -> ${file}.sig`);
}
