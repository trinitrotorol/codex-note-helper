# Changelog

## 0.5.1

- Preserve checked and unchecked headings and the current page for each
  level in the same input review. Parent titles turn off on each level change.
- Select just the first batch in document order when more headings match
  than the configured limit. Review and send the selection explicitly.
- After applying demo changes, explain that saving is optional and offer
  **Choose CLI source** to get started with your own notes.

## 0.5.0

- Review selected headings and the exact CLI input before sending. Remove
  headings from the request independently of the existing diff checklist.
  `confirmBeforeRun` now defaults to `always` and is machine-scoped.
- Exclude HTML comments from generation input outside code examples. Keep
  private comments on disk and retain annotations inside regenerated drafts
  at the end of the new text.
- Suggest another heading level if the preferred one has no matches. Switch
  levels or include parent titles for one request without changing settings.
- Run **Codex Notes: Try Offline Demo** to try locking a draft and applying
  one of two sample changes without a CLI, account or network request.
- Update the English and Japanese onboarding, Marketplace listing and demo.
  Diagnostics now clarifies that sign-in and generation are untested.

## 0.4.0

- Open separate bug report and feature request drafts on GitHub from the
  Command Palette. Review and submit them yourself. The commands do not
  attach note content, diagnostics or file paths.
- Generate or regenerate the heading at the cursor, including nested and
  Setext headings. Markdown CodeLens actions are enabled by default and can
  be hidden with `codexNoteHelper.showCodeLens`.
- Skip existing drafts in `emptyOnly` and `emptyOrBulletsOnly` batches before
  checking the target limit. **Generate Only Missing Drafts** also skips them
  under `appendAlways`. The normal `appendAlways` batch still refreshes them.
- Lock a hand-edited draft using an undoable change to its opening comment.
  Locked drafts are excluded from every generation mode. Existing 0.3.x notes
  need no migration. Unlock before returning a note to a 0.3.x client.
- Choose headings by title and original line number in a pending review.
  Preview and revise a subset without another Codex request, then explicitly
  apply it in one undo step or discard the proposal.
- Limit each prompt to the heading and its direct body. Exclude nested
  sections and ownership comments. Recognize common delimited YAML metadata
  at the top of a note so it does not receive heading actions.
- Add English and Japanese commands, settings and guidance. Exercise the
  installed VSIX with repeated headings, CodeLens, draft locks and partial
  edits on the minimum and stable VS Code versions.

## 0.3.4

- Replace the extension and Marketplace icon with a high-contrast, 256-pixel
  design that keeps the note-and-sparkles identity recognizable on light and
  dark surfaces down to 16 pixels.
- Add structural checks for the published icon's dimensions, PNG chunks,
  checksums, transparent margin, and hidden transparent-pixel content.

## 0.3.3

- Replace the illustrative Marketplace animation with a capture of the actual
  VS Code editing, generation, diff-review, and Apply flow. The recording uses
  only a fixed synthetic note and response and makes no Codex or provider
  request.
- Add a reproducible, isolated capture pipeline that audits visible text,
  renderer-only frames, PNG/GIF structure, metadata, and the staged VSIX before
  producing a release candidate. Capture profiles and raw audit artifacts stay
  outside Git and the packaged extension.

## 0.3.2

- Apply reviewed updates with a text-only VS Code workspace edit so editor
  groups, focus, and Markdown preview placement remain unchanged. Close only
  the exact extension-owned diff tab when a review ends.
- Add an Apply save-behavior setting. The safe default leaves edits unsaved;
  the opt-in mode saves only documents that were clean immediately before
  Apply, while continuing to respect VS Code Auto Save. Save failures,
  save-time changes, and a source document closed during cleanup are reported
  without retrying or misreporting the edit as saved.

## 0.3.1

- Keep generated proposals pending when the review notification is hidden or
  cleared instead of treating notification dismissal as Discard. Add persistent
  status-bar, editor-title, and Command Palette actions to reopen, apply, or
  discard the same proposal without another Codex request.
- Bind pending reviews to the original document object, URI, version, complete
  text snapshot, and preview URIs. Invalidate and clean them on document change,
  close/reopen, cancellation, explicit decision, or extension deactivation, and
  recheck the snapshot immediately before apply.
- Make missing-CLI failures actionable. When an eligible CLI bundle exists in
  the official OpenAI extension, offer its dedicated setting without enabling
  it automatically; otherwise offer the CLI-source chooser. Bundled selection
  requires explicit modal opt-in and still passes fingerprint consent and CLI
  compatibility checks.
- Add a localized Getting Started walkthrough for CLI source, diagnostics,
  saved Markdown, and the first reviewable proposal. Diagnostics completion is
  recorded only after a successful executable and flag check and does not submit
  a note-generation request.
- Use an English output-language default in the English manifest catalog and a
  Japanese default in the Japanese catalog while preserving explicit user and
  workspace settings.
- Record only allowlisted failure phase/reason codes and explicit process-start
  state. Omit stdout/stderr truncation fields when no Codex process started and
  continue to exclude raw messages, paths, prompts, note text, model output,
  stdout, stderr, and stack traces.
- Rewrite the Marketplace README around the user workflow, add English and
  Japanese quick starts, a synthetic metadata-free demo, a direct install
  command, free-versus-Codex-usage wording, and concise safety/troubleshooting
  guidance. Move development and release details to `CONTRIBUTING.md`.
- Expand accurate Marketplace search tags, add AI/Education categories and the
  Free pricing label, and provide a synthetic GitHub social-preview asset.

## 0.3.0

- Replace direct Codex file editing with a fixed structured-output contract,
  strict validation, and target-range application through VS Code
  `TextEditor.edit`.
- Open the mandatory diff beside the source preview and reacquire a live source
  editor before apply, avoiding preview-tab replacement and stale editor edits.
- Run Codex in a read-only, ephemeral sandbox with repository rules ignored;
  ignore user Codex configuration by default while retaining authentication.
- Use an isolated extension-storage runtime directory instead of the workspace
  as Codex's working directory; send only selected section data on stdin.
- Add mandatory first-run data consent with packaged privacy details,
  configurable target-summary confirmation, bounded input/targets/output/runtime,
  per-document run locking, cancellation, stale-document rejection, and a
  mandatory pre-apply diff with an explicit apply/discard decision. Web search
  or Codex user configuration now forces confirmation on every run.
- Resolve the machine-scoped Codex executable from `PATH` before an optional
  OpenAI-extension fallback, reject resolved executable components inside open
  workspaces or directly beside a standalone note, and require explicit
  fingerprint approval again when its identity changes.
- Validate every Codex JSON event even when progress UI is disabled, reject
  unknown events, failed turns, prohibited tool activity, and output after
  completion, and require the final agent message to precede a successful
  `turn.completed` event.
- Limit warnings to three strings of 160 characters and show all of them at the
  apply decision. Use section-ID ownership markers so parent and child headings
  keep independent generated blocks; generated headings are opaque, and safe
  user heading renames preserve the marker as a stable ownership identity.
- Reject generated raw HTML, control/bidirectional characters (including in
  warnings), damaged block structure, obfuscated destinations, and explicit
  URI schemes other than HTTP(S). Fail closed on
  malformed, nested, ambiguous, or boundary-crossing ownership markers with a
  document-specific recovery message.
- Move diagnostic logs from the workspace to extension-owned global storage,
  make sanitization unconditional, and remove the old log settings.
- Run on local and remote extension hosts for file-backed Markdown documents,
  including standalone files; explicitly reject untrusted, virtual, untitled,
  Git, and diff documents.
- Rename the visible commands to `Generate and Review Target Heading Updates`,
  `List Target Headings`, and `Run Diagnostics`,
  retain their old command IDs as hidden runtime aliases, and add
  `Cancel Active Run`.
- Remove the conflicting `Ctrl+K Ctrl+Q` / `Cmd+K Cmd+Q` default keybinding.
- Localize manifest commands and settings in English and Japanese, add readable
  enum labels and descriptions, and constrain `headingLevel` to integer H1–H6.
- Add a dedicated high-contrast Marketplace and extension-list icon.
- Add pinned, hash-verified local Node.js setup, repository-wide JavaScript
  syntax verification, prepublish checks, immutable GitHub Actions, Dependabot,
  cross-platform verification, strict VSIX packaging, and installed-VSIX tests
  on VS Code 1.85.0 and latest stable.
- Make tagged publication single-flight and immutable: tags must point into
  `main`, every retry rebuilds the tagged source and compares its payload with
  any draft asset, partial or mismatched drafts are repaired, the remote tag is
  revalidated, and an existing Marketplace version must have the same extension
  payload before the GitHub draft can be published.
- Bound the active generation deadline across executable resolution, probing,
  and generation while excluding user consent/review time. Fingerprint all
  executable artifacts with SHA-256 and revalidate after consent and before
  generation to reject content replacement races.
- Bound Windows process-tree teardown and its `taskkill` helper so cancellation
  or timeout cannot remain blocked by a hung termination subprocess.
- Restrict runtime Diagnostics to settings, extension storage, executable
  permission and CLI compatibility, isolation state, and diagnostic-log
  presence; diagnostics is single-flight and cancelled during extension
  deactivation. Temporary schema cleanup failures are written to its Output
  channel.
- Release per-document concurrency slots before terminal notifications are
  dismissed, so an unattended success/error message cannot block another run
  or extension deactivation.
- Cancel an active run as soon as its source document changes or closes, while
  ignoring the extension's own validated apply edit. Concurrent cancellation
  choices now show a shortened parent location for duplicate filenames.

## 0.2.2

- Rename the extension to Codex Note Helper to reflect non-research note modes.
- Add progress notifications for `codex exec --json`.
- Add privacy-preserving minimal failure logs.
- Add commands for deleting failure logs, changing mode, changing fill policy,
  and running self tests.
- Add job-hunting note mode and bullets-only append support.
