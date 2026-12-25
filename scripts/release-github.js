"use strict";

const fs = require("node:fs");
const { releaseContext, sha256, output } = require("./release");

async function github(path, { method = "GET", body, upload = false } = {}) {
  if (!process.env.GH_TOKEN) throw new Error("GitHub release token is missing.");
  const host = upload ? "uploads.github.com" : "api.github.com";
  const response = await fetch(`https://${host}/repos/${releaseContext().repository}/releases${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "Content-Type": upload ? "application/octet-stream" : "application/json"
    },
    body: upload ? body : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(60000)
  });
  if (!response.ok) throw new Error(`GitHub release ${method} failed with HTTP ${response.status}.`);
  return response.json();
}

// A by-tag GET only finds published releases. The authenticated list includes drafts.
async function findDraft(tag, api) {
  let match;
  for (let page = 1; ; page++) {
    const releases = await api(`?per_page=100&page=${page}`);
    for (const release of releases) {
      if (release.tag_name !== tag) continue;
      if (!release.draft) throw new Error("A public GitHub release is immutable.");
      if (match) throw new Error("Multiple drafts for this tag. Resolve the duplicate before retrying.");
      match = release;
    }
    if (releases.length < 100) return match;
  }
}

function missingAssets(release, context, expected) {
  if (!release.draft || release.prerelease || release.tag_name !== context.tag ||
      !Number.isSafeInteger(release.id)) {
    throw new Error("Unexpected GitHub release identity or state.");
  }
  const missing = new Map(expected);
  for (const asset of release.assets) {
    if (asset.state !== "uploaded" || !missing.has(asset.name) ||
        asset.digest !== `sha256:${missing.get(asset.name)}`) {
      throw new Error("Unexpected or mismatched draft asset. Refusing to overwrite it.");
    }
    missing.delete(asset.name);
  }
  return missing;
}

async function updateRelease(mode, context, env = process.env, api = github) {
  const { tag, filename } = context;
  const digest = env.VSIX_SHA256;
  if (!/^[0-9a-f]{64}$/u.test(digest)) throw new Error("Missing tested VSIX checksum.");
  const checksum = Buffer.from(`${digest}  ${filename}\n`);
  const expected = new Map([[filename, digest], [`${filename}.sha256`, sha256(checksum)]]);
  let draft = await findDraft(tag, api);

  if (mode === "draft") {
    const vsix = fs.readFileSync(context.file);
    if (sha256(vsix) !== digest) throw new Error("VSIX changed after testing.");
    draft ??= await api("", {
      method: "POST",
      body: { tag_name: tag, name: `Codex Note Helper ${tag}`, draft: true, generate_release_notes: true }
    });
    for (const name of missingAssets(draft, context, expected).keys()) {
      await api(`/${draft.id}/assets?name=${encodeURIComponent(name)}`, {
        method: "POST", upload: true, body: name === filename ? vsix : checksum
      });
    }
    const saved = await api(`/${draft.id}`);
    if (saved.id !== draft.id || missingAssets(saved, context, expected).size) {
      throw new Error("GitHub draft upload is incomplete.");
    }
    return draft.id;
  }

  if (mode !== "publish" || !draft || String(draft.id) !== env.DRAFT_ID ||
      missingAssets(draft, context, expected).size) {
    throw new Error("The verified GitHub draft is missing or has changed.");
  }
  const published = await api(`/${draft.id}`, { method: "PATCH", body: { draft: false } });
  if (published.id !== draft.id || published.tag_name !== tag || published.draft !== false) {
    throw new Error("GitHub did not confirm publication.");
  }
}

if (require.main === module) {
  updateRelease(process.argv[2], releaseContext()).then((id) => {
    if (id) output("draft-id", id);
  }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { updateRelease };
