"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { parse } = require("yaml");
const { releaseContext, verifyRef } = require("../scripts/release");

const source = fs.readFileSync(path.join(__dirname, "../.github/workflows/release.yml"), "utf8");
const { on, jobs, permissions, concurrency } = parse(source);
const marketplace = jobs["publish-marketplace"];
const final = jobs["publish-github"];

test("only the tagged Marketplace job can request an OIDC token", () => {
  assert.deepEqual(on, { push: { tags: ["v*.*.*"] } });
  assert.deepEqual(permissions, { contents: "read" });
  assert.deepEqual(concurrency, { group: "release-${{ github.ref }}", "cancel-in-progress": false });
  assert.doesNotMatch(source, /VSCE_PAT|secrets[.[]|--pat\b|--azure-credential|--skip-duplicate/u);
  assert.equal(marketplace.environment, "vscode-marketplace");
  for (const [name, job] of Object.entries(jobs)) {
    const expected = { contents: ["draft", "publish-github"].includes(name) ? "write" : "read" };
    if (job === marketplace) expected["id-token"] = "write";
    else assert.equal(job.environment, undefined);
    assert.deepEqual(job.permissions ?? permissions, expected);
    for (const { uses, with: inputs } of job.steps) {
      if (uses) assert.match(uses, /@[0-9a-f]{40}$/u);
      if (uses?.startsWith("actions/checkout@")) assert.equal(inputs["persist-credentials"], false);
      if (uses?.startsWith("actions/setup-node@") && job.permissions) {
        assert.equal(inputs["package-manager-cache"], false);
      }
    }
  }
  assert.equal((source.match(/\bvsce publish\b/gu) || []).length, 1);
  assert.doesNotMatch(JSON.stringify(marketplace), /GH_TOKEN|github\.token/u);
});

test("a tested artifact goes through draft, OIDC publication, then verified finalization", () => {
  assert.deepEqual(jobs["verify-platforms"].strategy.matrix.os, [
    "ubuntu-latest", "windows-latest", "macos-latest"
  ]);
  assert.deepEqual(jobs["verify-extension-host"].strategy.matrix["vscode-version"], ["1.85.0", "stable"]);
  assert.deepEqual(jobs.prepare.needs, ["verify-platforms", "verify-extension-host"]);
  assert.equal(jobs.prepare.if, "github.repository == 'trinitrotorol/codex-note-helper'");
  assert.equal(jobs.draft.needs, "prepare");
  assert.deepEqual(marketplace.needs, ["prepare", "draft"]);
  assert.deepEqual(final.needs, ["prepare", "draft", "publish-marketplace"]);
  assert.equal(final.if, undefined);
  const prepare = jobs.prepare.steps;
  assert.match(prepare.at(-3).run, /SOURCE_DATE_EPOCH[\s\S]*package:strict[\s\S]*test:vscode/u);
  assert.equal(prepare.at(-2).run, "node scripts/release-marketplace.js digest");
  assert.match(prepare.at(-1).uses, /^actions\/upload-artifact@/u);
  for (const job of [jobs.draft, marketplace]) {
    const download = job.steps.find((step) => step.uses?.startsWith("actions/download-artifact@"));
    assert.equal(download.with["artifact-ids"], "${{ needs.prepare.outputs.artifact-id }}");
    assert.equal(download.with["digest-mismatch"], "error");
    assert.equal(download.with.path, "${{ runner.temp }}/release");
  }
  assert.equal(jobs.draft.steps.at(-1).run, "node scripts/release-github.js draft");
  const inspect = marketplace.steps.at(-2);
  assert.equal(inspect.run, "node scripts/release-marketplace.js inspect");
  assert.deepEqual(inspect.env, {
    VSIX_SHA256: "${{ needs.prepare.outputs.sha }}",
    PAYLOAD_SHA256: "${{ needs.prepare.outputs.payload }}"
  });
  const publish = marketplace.steps.at(-1);
  assert.equal(publish.if, "steps.marketplace.outputs.mode == 'publish'");
  assert.match(publish.run, /^node scripts\/release\.js\n\.\/node_modules\/\.bin\/vsce publish --oidc [\s\S]*--packagePath /u);
  assert.deepEqual(final.steps.slice(-3).map((step) => step.run), [
    "node scripts/release-marketplace.js verify",
    "node scripts/release.js",
    "node scripts/release-github.js publish"
  ]);
  assert.equal(final.steps.at(-1).env.DRAFT_ID, "${{ needs.draft.outputs.draft-id }}");
});

test("release ref checks accept only the matching manifest tag on main", () => {
  const tag = `v${require("../package.json").version}`;
  const ref = `refs/tags/${tag}`;
  const env = {
    GITHUB_REPOSITORY: "trinitrotorol/codex-note-helper", GITHUB_SHA: "abc",
    GITHUB_REF: ref, GITHUB_REF_NAME: tag, RUNNER_TEMP: __dirname
  };
  for (const other of [
    { GITHUB_REF: `refs/heads/${tag}` }, { GITHUB_REF_NAME: "v1.2.3-moved" },
    { GITHUB_REPOSITORY: "fork/codex-note-helper" }
  ]) {
    assert.throws(() => releaseContext({ ...env, ...other }), /manifest tag/u);
  }
  function simulate(lines, head = "abc", onMain = true) {
    const calls = [];
    verifyRef(env, (command, ...args) => {
      calls.push(command);
      if (command === "ls-remote") return lines;
      if (command === "rev-parse") return head;
      if (command === "merge-base") {
        assert.deepEqual(args, ["--is-ancestor", "abc", "origin/main"]);
        if (!onMain) throw new Error("not on main");
      }
    });
    assert.deepEqual(calls, ["ls-remote", "rev-parse", "fetch", "merge-base"]);
  }
  simulate(`abc\t${ref}`);
  simulate(`def\t${ref}\nabc\t${ref}^{}`);
  assert.throws(() => simulate(""), /tested commit/u);
  assert.throws(() => simulate(`abc\t${ref}\ndef\t${ref}^{}`), /tested commit/u);
  assert.throws(() => simulate(`abc\t${ref}`, "def"), /tested commit/u);
  assert.throws(() => simulate(`abc\t${ref}`, "abc", false), /not on main/u);
});
