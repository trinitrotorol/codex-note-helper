"use strict";

const fs = require("node:fs");
const { setTimeout: delay } = require("node:timers/promises");
const { extensionPayloadDigest } = require("./compare-vsix-payload");
const { releaseContext, sha256, output } = require("./release");

const gallery = "https://marketplace.visualstudio.com/_apis/public/gallery";

async function packageDigests(context) {
  const bytes = fs.readFileSync(context.file);
  return { sha: sha256(bytes), payload: await extensionPayloadDigest(bytes, context) };
}

async function hasPackage(context, payload, request) {
  const { publisher, name, version } = context;
  const url = `${gallery}/publishers/${publisher}/vsextensions/${name}/${version}/vspackage`;
  const response = await request(url, { cache: "no-store", signal: AbortSignal.timeout(60000) });
  if (response.status === 404) return false;
  if (response.status !== 200) {
    throw new Error(`Marketplace package lookup failed with HTTP ${response.status}.`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (await extensionPayloadDigest(bytes, context) !== payload) {
    throw new Error("Marketplace extension payload differs from the tested VSIX.");
  }
  return true;
}

async function inspect(context, expected, request = fetch) {
  const { sha, payload } = await packageDigests(context);
  if (sha !== expected.VSIX_SHA256 || payload !== expected.PAYLOAD_SHA256) {
    throw new Error("Downloaded VSIX checksum or payload differs from the tested package.");
  }
  return await hasPackage(context, payload, request) ? "existing" : "publish";
}

function hasFlag(flags, flag) {
  return typeof flags === "string" && flags.split(/,\s*/u).includes(flag);
}

// The package endpoint can serve a VSIX while Marketplace still shows Verifying.
async function isValidated({ publisher, name, version }, request) {
  const response = await request(`${gallery}/extensionquery`, {
    method: "POST",
    headers: {
      Accept: "application/json;api-version=7.2-preview.1",
      "Content-Type": "application/json",
      "Cache-Control": "no-cache"
    },
    body: JSON.stringify({
      filters: [{
        criteria: [
          { filterType: 7, value: `${publisher}.${name}` },
          { filterType: 8, value: "Microsoft.VisualStudio.Code" }
        ],
        pageNumber: 1, pageSize: 1
      }],
      assetTypes: [],
      flags: 147
    }),
    signal: AbortSignal.timeout(30000)
  });
  if (response.status !== 200) {
    throw new Error(`Marketplace validation lookup failed with HTTP ${response.status}.`);
  }
  const { extensions } = (await response.json()).results[0];
  return extensions.some((extension) =>
    extension.publisher.publisherName === publisher &&
    extension.extensionName === name &&
    hasFlag(extension.flags, "public") &&
    hasFlag(extension.flags, "validated") &&
    extension.versions.some((entry) =>
      entry.version === version && hasFlag(entry.flags, "validated"))
  );
}

async function verify(context, payload, request = fetch, wait = delay) {
  for (let attempt = 1; attempt <= 30; attempt++) {
    if (await isValidated(context, request) && await hasPackage(context, payload, request)) {
      console.log(`Marketplace ${context.version} is validated and matches the tested VSIX.`);
      return;
    }
    if (attempt < 30) {
      console.log(`Waiting for Marketplace validation (${attempt}/30).`);
      await wait(30000);
    }
  }
  throw new Error("Marketplace validation is pending. Leave the GitHub release in draft.");
}

async function main(mode) {
  const context = releaseContext();
  if (mode === "digest") {
    const { sha, payload } = await packageDigests(context);
    output("sha", sha);
    output("payload", payload);
  } else if (mode === "inspect") {
    output("mode", await inspect(context, process.env));
  } else if (mode === "verify") {
    await verify(context, process.env.PAYLOAD_SHA256);
  } else {
    throw new Error("Expected digest, inspect, or verify.");
  }
}

if (require.main === module) {
  main(process.argv[2]).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { packageDigests, inspect, verify };
