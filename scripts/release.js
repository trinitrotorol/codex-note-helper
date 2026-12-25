"use strict";

const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const manifest = require("../package.json");

function releaseContext(env = process.env) {
  const { publisher, name, version } = manifest;
  const repository = "trinitrotorol/codex-note-helper";
  const tag = `v${version}`;
  if (
    env.GITHUB_REPOSITORY !== repository ||
    `${publisher}/${name}` !== repository ||
    !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(version) ||
    env.GITHUB_REF !== `refs/tags/${tag}` ||
    env.GITHUB_REF_NAME !== tag
  ) {
    throw new Error("Release requires the canonical repository and the exact vX.Y.Z manifest tag.");
  }
  const filename = `${name}-${version}.vsix`;
  return {
    repository, tag, publisher, name, version, filename,
    file: path.join(env.RUNNER_TEMP, "release", filename)
  };
}

function verifyRef(env = process.env, git = (...args) =>
  execFileSync("git", args, { encoding: "utf8" }).trim()) {
  const { tag } = releaseContext(env);
  const ref = `refs/tags/${tag}`;
  const refs = new Map(git("ls-remote", "origin", ref, `${ref}^{}`)
    .split("\n").map((line) => line.split("\t").reverse()));
  const commit = refs.get(`${ref}^{}`) || refs.get(ref);
  if (!commit || commit !== env.GITHUB_SHA || git("rev-parse", "HEAD") !== commit) {
    throw new Error("The remote tag or checkout does not match the tested commit.");
  }
  git("fetch", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main");
  git("merge-base", "--is-ancestor", commit, "origin/main");
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function output(key, value) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

if (require.main === module) {
  verifyRef();
}

module.exports = { releaseContext, verifyRef, sha256, output };
