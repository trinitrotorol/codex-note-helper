"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const JSZip = require("jszip");
const { sha256 } = require("../scripts/release");
const { updateRelease } = require("../scripts/release-github");
const { packageDigests, inspect, verify } = require("../scripts/release-marketplace");

const manifest = { publisher: "trinitrotorol", name: "codex-note-helper", version: "1.2.3" };

async function archive(content = "tested", metadata = "unsigned", identity = manifest) {
  const zip = new JSZip();
  zip.file("extension/package.json", JSON.stringify(identity));
  zip.file("extension/main.js", content);
  zip.file("extension.vsixmanifest", metadata);
  return zip.generateAsync({ type: "nodebuffer" });
}

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "note-helper-release-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filename = "codex-note-helper-1.2.3.vsix";
  const context = { ...manifest, tag: "v1.2.3", filename, file: path.join(dir, filename) };
  fs.writeFileSync(context.file, await archive());
  const { sha, payload } = await packageDigests(context);
  const env = { VSIX_SHA256: sha, PAYLOAD_SHA256: payload };
  return { context, env };
}

test("only an explicit 404 permits publishing an intact, tested artifact", async (t) => {
  const { context, env } = await fixture(t);
  const missing = async (url) => {
    assert.match(url, /\/trinitrotorol\/vsextensions\/codex-note-helper\/1\.2\.3\/vspackage$/u);
    return new Response(null, { status: 404 });
  };
  assert.equal(await inspect(context, env, missing), "publish");
  for (const status of [403, 429, 500]) {
    await assert.rejects(inspect(context, env, async () => new Response(null, { status })), /lookup failed/u);
  }
  for (const key of Object.keys(env)) {
    await assert.rejects(inspect(context, { ...env, [key]: "changed" }, assert.fail), /checksum or payload/u);
  }
  fs.writeFileSync(context.file, await archive("tested", "other", { ...manifest, publisher: "other" }));
  await assert.rejects(inspect(context, env, assert.fail), /VSIX publisher/u);
});

test("reruns accept a repackaged identical version and reject a changed payload", async (t) => {
  const { context, env } = await fixture(t);
  const same = async () => new Response(await archive("tested", "signed"));
  assert.equal(await inspect(context, env, same), "existing");
  const changed = async () => new Response(await archive("other"));
  await assert.rejects(inspect(context, env, changed), /payload differs/u);
});

test("GitHub finalization waits for this exact public, validated version and payload", async (t) => {
  const { context, env } = await fixture(t);
  const steps = [
    ["validated, public", "1.2.2", "validated"],
    ["validated", "1.2.3", "validated"],
    ["validated, public", "1.2.3", "unvalidated"],
    ["validated, public", "1.2.3", "validated"],
    ["validated, public", "1.2.3", "validated"]
  ];
  let downloads = 0;
  let waits = 0;
  const request = async (url, options) => {
    if (url.endsWith("/vspackage")) {
      downloads++;
      return downloads === 1 ? new Response(null, { status: 404 }) : new Response(await archive());
    }
    assert.equal(options.method, "POST");
    assert.equal(JSON.parse(options.body).filters[0].criteria[0].value, "trinitrotorol.codex-note-helper");
    const [flags, version, state] = steps.shift();
    const extension = {
      publisher: { publisherName: manifest.publisher }, extensionName: manifest.name,
      flags, versions: [{ version, flags: state }]
    };
    return Response.json({ results: [{ extensions: [extension] }] });
  };
  await verify(context, env.PAYLOAD_SHA256, request, async () => waits++);
  assert.equal(waits, 4);
  assert.equal(downloads, 2);
  steps.push(["public, validated", "1.2.3", "validated"]);
  await assert.rejects(verify(context, "wrong digest", request, assert.fail), /payload differs/u);
  await assert.rejects(verify(context, env.PAYLOAD_SHA256, async () => new Response(null, { status: 503 })), /503/u);
});

test("a rerun finds a draft on later pages, resumes missing uploads, and publishes that ID once", async (t) => {
  const { context, env } = await fixture(t);
  const draft = { id: 12, tag_name: context.tag, draft: true, assets: [] };
  let created = false;
  let published = false;
  let uploads = 0;
  const api = async (endpoint, options = {}) => {
    if (endpoint === "?per_page=100&page=1") return Array(100).fill({ tag_name: "v1.0.0" });
    if (endpoint === "?per_page=100&page=2") return created ? [draft] : [];
    if (endpoint === "") {
      assert.equal(created, false);
      assert.equal(options.method, "POST");
      assert.equal(options.body.draft, true);
      assert.equal(options.body.tag_name, context.tag);
      created = true;
      return draft;
    }
    if (endpoint.startsWith("/12/assets?name=")) {
      assert.equal(options.upload, true);
      const name = endpoint.split("=")[1];
      assert.equal(options.method, "POST");
      if (name.endsWith(".sha256")) {
        assert.equal(options.body.toString(), `${env.VSIX_SHA256}  ${context.filename}\n`);
        if (uploads === 1) {
          uploads++;
          throw new Error("interrupted upload");
        }
      }
      uploads++;
      draft.assets.push({ name, digest: `sha256:${sha256(options.body)}`, state: "uploaded" });
      return;
    }
    assert.equal(endpoint, "/12");
    if (options.method === "PATCH") {
      assert.deepEqual(options.body, { draft: false });
      assert.equal(published, false);
      published = true;
      draft.draft = false;
    }
    return draft;
  };
  await assert.rejects(updateRelease("draft", context, env, api), /interrupted upload/u);
  assert.equal(await updateRelease("draft", context, env, api), 12);
  assert.equal(await updateRelease("draft", context, env, api), 12);
  assert.equal(uploads, 3);
  assert.equal(draft.assets.length, 2);
  assert.equal(published, false);
  await assert.rejects(updateRelease("publish", context, { ...env, DRAFT_ID: "13" }, api), /changed/u);
  await updateRelease("publish", context, { ...env, DRAFT_ID: "12" }, api);
  assert.equal(published, true);
  await assert.rejects(updateRelease("draft", context, env, api), /immutable/u);
});

test("duplicate or modified drafts never get overwritten or published", async (t) => {
  const { context, env } = await fixture(t);
  const draft = { id: 9, tag_name: context.tag, draft: true, assets: [] };
  const bad = { name: context.filename, digest: "sha256:wrong", state: "uploaded" };
  for (const matches of [[draft, { ...draft, id: 11 }], [{ ...draft, assets: [bad] }]]) {
    for (const mode of ["draft", "publish"]) {
      const api = async (url, options) => {
        assert.equal(options, undefined);
        return matches;
      };
      await assert.rejects(updateRelease(mode, context, { ...env, DRAFT_ID: "9" }, api),
        /Multiple drafts|mismatched draft asset/u);
    }
  }
  fs.writeFileSync(context.file, "tampered");
  await assert.rejects(updateRelease("draft", context, env, async () => []), /changed after testing/u);
});
