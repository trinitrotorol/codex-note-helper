"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const JSZip = require("jszip");

function updateFramed(hash, value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8");
  const length = Buffer.allocUnsafe(8);
  length.writeBigUInt64BE(BigInt(buffer.length));
  hash.update(length);
  hash.update(buffer);
}

async function extensionPayloadDigest(source, expectedManifest) {
  const bytes = Buffer.isBuffer(source) ? source : fs.readFileSync(source);
  const archive = await JSZip.loadAsync(bytes, {
    checkCRC32: true
  });
  const entries = Object.values(archive.files)
    .filter((entry) => !entry.dir && entry.name.startsWith("extension/"))
    .sort((left, right) => left.name.localeCompare(right.name, "en"));
  if (
    entries.length === 0 ||
    !entries.some((entry) => entry.name === "extension/package.json")
  ) {
    const fileName = Buffer.isBuffer(source) ? "Package" : path.basename(source);
    throw new Error(`${fileName} has no VSIX extension payload.`);
  }
  if (expectedManifest) {
    const manifest = JSON.parse(await archive.file("extension/package.json").async("string"));
    for (const field of ["publisher", "name", "version"]) {
      if (manifest[field] !== expectedManifest[field]) {
        throw new Error(`VSIX ${field} does not match the tagged manifest.`);
      }
    }
  }

  const hash = crypto.createHash("sha256");
  for (const entry of entries) {
    updateFramed(hash, entry.name);
    updateFramed(hash, await entry.async("nodebuffer"));
  }
  return hash.digest("hex");
}

async function main() {
  const [leftPath, rightPath] = process.argv.slice(2);
  if (!leftPath || !rightPath) {
    throw new Error("Usage: compare-vsix-payload.js <left.vsix> <right.vsix>");
  }
  const [leftDigest, rightDigest] = await Promise.all([
    extensionPayloadDigest(leftPath),
    extensionPayloadDigest(rightPath)
  ]);
  if (leftDigest !== rightDigest) {
    throw new Error(
      `VSIX extension payloads differ (${leftDigest} != ${rightDigest}).`
    );
  }
  console.log(`VSIX extension payload SHA-256: ${leftDigest}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error && error.message ? error.message : error);
    process.exitCode = 1;
  });
}

module.exports = { extensionPayloadDigest };
