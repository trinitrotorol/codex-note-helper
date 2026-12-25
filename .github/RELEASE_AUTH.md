# Release authentication

Tagged releases use [Marketplace Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing)
through GitHub Actions OIDC. The pinned `@vscode/vsce` CLI runs `publish --oidc`
on the tested VSIX. There is no stored Marketplace credential or PAT fallback.

## Trust configuration

Keep the following values in sync when renaming the repository, workflow, or
environment. Only a publisher administrator needs to configure the policy.

| [Marketplace policy](https://marketplace.visualstudio.com/manage/publishers/trinitrotorol) | Value |
| --- | --- |
| Policy name | `codex-note-helper-release` |
| Provider | GitHub Actions |
| Repository owner | `trinitrotorol` |
| Repository | `codex-note-helper` |
| Workflow | `release.yml` |
| Environment | `vscode-marketplace` |

In [GitHub Environments](https://github.com/trinitrotorol/codex-note-helper/settings/environments),
configure `vscode-marketplace` with **Selected branches and tags** and a single
**tag** rule `v*.*.*`. No branch rule or manual approval is needed. Keep the
environment free of secrets. The workflow also checks the exact `vX.Y.Z`
manifest version, tagged checkout, and ancestry on `main`. Restrict tag creation
to trusted maintainers. Review changes to workflows, release scripts and
dependencies before tagging.

## Publication sequence

1. Push a new tag on the reviewed commit. Existing tags and public releases are
   immutable. A push to `main` alone runs CI without publishing.
2. After the platform and VS Code host gates, `prepare` builds with the tagged
   commit timestamp, tests the installed VSIX and records its SHA-256 and
   extension payload digest. Downstream jobs use the same Actions artifact ID.
3. `draft` has `contents: write` and no OIDC permission. It finds drafts through
   the authenticated releases list, uploads missing assets and verifies GitHub's
   digests for the tested VSIX and the `.sha256` file.
4. Only `publish-marketplace` has `id-token: write`, with `contents: read`.
   It checks the VSIX checksum, extension identity and payload before invoking
   `vsce`. An existing version must match the tested extension payload. Only a
   package lookup returning HTTP 404 permits a new upload. The CLI exchanges a
   GitHub OIDC token for a short-lived Marketplace credential at publication time.
5. `publish-github` waits for the public gallery to mark this version validated
   and compares its downloaded payload. It rechecks the remote tag, draft ID
   and asset digests before making that draft public. This job has
   `contents: write` and no OIDC permission.

## Recovery and first release

- If authentication fails, check **Trusted Publishing → Manage**, the exact
  fields above, the environment deployment rules and the failed job. Never
  print a token, add a PAT, or grant OIDC to another job.
- If Marketplace is still verifying after the polling window, wait for the
  review to finish and rerun the failed job. A retry skips an identical
  Marketplace version. If an artifact expired, rerun the entire workflow on
  the original tag.
- For duplicate drafts or conflicting assets, inspect the tag, IDs and
  checksums before any manual repair. The workflow refuses to replace
  mismatched assets or edit a published release.
- On the next real version, confirm the policy's **Last used** time, the
  validated Marketplace version, and the published GitHub assets before
  closing [the OIDC migration issue](https://github.com/trinitrotorol/codex-note-helper/issues/3).
  The policy can show **Active** before its first token exchange.
