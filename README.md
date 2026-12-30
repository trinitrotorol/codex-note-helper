# Codex Note Helper — AI Markdown Drafts

[日本語](README.ja.md)

Draft missing Markdown sections with Codex CLI. Protect your edits, review
the diff, and apply only the changes you want.

You revised **Self-attention** by hand. Lock it, preview drafts for **KV cache**
and **Speculative decoding**, then keep just **KV cache** in one undoable edit.

![VS Code demo showing a locked edit, two sample drafts, and only KV cache selected and applied.](media/demo.gif)

**Try it without an account.** Open the Command Palette in a trusted VS Code
window and run **Codex Notes: Try Offline Demo**. Click **Preview locally**,
then **Choose headings…**. Uncheck the second item, press Enter and click
**Apply 1 of 2**. The demo uses fixed examples in a new unsaved note.
It never starts Codex CLI or sends a request. You can close the sample without
saving. To use your own notes, click **Choose CLI source** in the confirmation
after applying a sample change.

[Install from the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=trinitrotorol.codex-note-helper)

```sh
code --install-extension trinitrotorol.codex-note-helper
```

The extension itself is free. Running Codex can consume included or purchased
plan usage and, depending on the configured CLI provider, can incur provider
charges. Codex authentication and provider terms still apply. Codex Note Helper
does not require or store a separate API key.

## Use your own Markdown

1. Install and sign in to Codex CLI on the VS Code extension host. Run
   **Codex Notes: Choose Codex CLI Source** to select it or explicitly use the
   official OpenAI extension's bundled CLI.
2. Run **Codex Notes: Run Diagnostics**. This checks the executable and required
   flags. It cannot verify sign-in or whether a generation request will succeed.
3. Open a saved Markdown file in a trusted window and try this outline.

   ```markdown
   # Transformer notes

   ## KV cache

   ## Speculative decoding
   ```

4. Run **Codex Notes: Generate Only Missing Drafts**. The H1 contains other
   headings, so the extension offers the two empty H2 sections for this run.
5. Check the selected text and expand **Exact CLI input, including preferences**.
   Uncheck anything you want to keep local. **Send to Codex CLI** submits the
   selected sections. Cancel or close the tab to stop before sending.
6. Review the diff. Choose **Apply** or **Discard**. If the notification
   disappears, use the status bar to reopen the same proposal.

For a single section, click **Generate with Codex** above its heading or run
**Generate or Regenerate Current Heading**. No keyboard shortcuts are assigned.

## Work one heading at a time

If your note already has 25 drafts and you add one heading, run
**Generate Only Missing Drafts**. Only the new heading goes to Codex and
counts against the default limit of 25.

| Goal | Action |
| --- | --- |
| Draft or revise one section | Click **Generate with Codex** or **Regenerate** above the heading. The command also works from the section body. |
| Keep a hand-edited draft | Click **Lock draft** to exclude it from individual and batch updates. Use **Unlock draft** when you want to revise it. |
| Keep some changes | Use **Choose headings…** in the notification or the checklist in the diff toolbar. Check the headings to keep and press Enter to preview them. Original line numbers distinguish duplicate titles. |
| Change your mind | Reopen the checklist before Apply. Escape or an empty selection keeps the previous diff. Changing the selection never calls Codex again. |

Inspect the filtered diff and click **Apply** to accept the checked edits in
one undo step and discard the remaining proposals. This second selection
controls only what changes in your file. Use the input review before sending
to control what leaves your editor.

Locking changes only the `locked` flag on the draft's opening Markdown
comment. It starts no CLI and leaves saving to you or VS Code Auto Save.
After saving, the lock survives a reopen or heading rename. Unlock drafts
before sharing a note with a 0.3.x client, which rejects unknown markers.

## Batch generation

Batch commands and the target list prefer `headingLevel`. If it has no
eligible headings, the level with the most matches is suggested. Ties favor
the shallower level. Use the level selector in input review to choose another
eligible level. The choice lasts for one run and never changes your settings.
Individual actions work at any level. All actions respect `fillPolicy`.

During input review, each heading level keeps its own checkboxes and page.
Switching levels turns off **Include parent titles for this run**. Closing
the review clears your selections.

If a level has more than `maxTargetHeadings` matches, **Select only the first 25**
replaces your selection with the first 25 matches in document order. The
number follows your configured limit. Review the selection before clicking
**Send to Codex CLI**. Remaining headings are never queued automatically.

- `emptyOnly` targets empty sections. Batches skip existing drafts by default.
- `emptyOrBulletsOnly` also allows source lists. Batches still skip existing drafts.
- `appendAlways` includes every unlocked section at the selected level,
  including existing drafts. Use **Generate Only Missing Drafts** to keep them.

## Generation modes

- `research`: concise research notes; references are included only when they can
  be verified, and web search remains opt-in.
- `general`: concise explanatory notes without mandatory references.
- `jobHunting`: company, role-fit, selection, and interview-preparation notes.

## Safety at a glance

- The input review opens by default. It shows the title and direct Markdown
  of each target, including a previous draft on regeneration. The input stops
  at the next user heading. Unchecked sections, ownership markers, file paths
  and ordinary HTML comments are excluded. Comment examples inside code stay
  in the input. Check the exact input before sending sensitive notes.
- For repeated titles such as **Methods**, turn on **Include parent titles for
  this run** to distinguish papers. This adds only the ancestor titles to each
  target. The option starts off each time. Parent bodies and sibling sections
  are excluded. Selected content can still cover most of a note.
- Codex runs from extension-owned storage in a read-only, ephemeral sandbox;
  repository rules are ignored, approval mode is fixed to `never`, and shell,
  app, hook, and multi-agent tools are disabled.
- Web search is off by default. Enabling it, or enabling Codex user
  configuration, forces a confirmation on every run.
- Every event and structured update is bounded and checked. A successful process
  exit alone never authorizes an edit.
- The same open document instance, version, and text are rechecked before apply.
  A stale, closed, or reopened document invalidates the proposal.
- A diff and explicit decision are mandatory. A hidden or cleared notification
  leaves the proposal pending; it is not treated as Discard.

Structural validation does not guarantee factual correctness. Review generated
content and sources. Do not use confidential notes until the configured Codex
provider and its retention policy are acceptable. See [Security](SECURITY.md)
for the complete threat model and controls.

Codex Note Helper itself sends no separate analytics or usage telemetry. VS Code,
the Codex CLI, and the configured provider have their own policies and settings.

## Requirements for Codex generation

- VS Code 1.85.0 or newer.
- A trusted VS Code window and a saved local or remote Markdown file.
- A compatible Codex CLI available from `PATH`, an explicitly configured
  absolute path, or an explicitly enabled bundle from the official OpenAI VS
  Code extension.
- Codex authentication on the extension host. For Remote SSH, WSL, Dev
  Containers, and Codespaces, install and authenticate the CLI remotely.

Only `file` and `vscode-remote` documents are accepted. Untitled documents,
Git/diff documents, virtual workspaces, and untrusted workspaces are rejected.
The offline demo alone uses an untitled sample in a trusted window.

## Commands

| Command | Purpose |
| --- | --- |
| **Try Offline Demo** | Review sample drafts without Codex CLI, credentials or network access. |
| **Generate and Review Target Heading Updates** | Generate, validate, and open a mandatory diff. |
| **Generate or Regenerate Current Heading** | Propose changes only for the heading at the cursor. |
| **Generate Only Missing Drafts** | Skip existing drafts in any batch policy. |
| **Lock or Unlock Current Draft** | Toggle protection for the draft at the cursor. |
| **Choose Headings in Pending Changes** | Preview a subset of a multi-heading proposal. |
| **Review Pending Changes** | Reopen an existing diff without another Codex request. |
| **Apply Pending Changes** | Apply the active validated proposal after a fresh snapshot check. |
| **Discard Pending Changes** | Explicitly discard the active proposal. |
| **Cancel Active Run** | Cancel generation or invalidate a pending review. |
| **Choose Codex CLI Source** | Choose `PATH`, an available official bundle, or open the absolute-path setting. |
| **Run Diagnostics** | Verify storage, trust, executable permission, CLI version, and required flags. |
| **List Target Headings** | Preview sections selected by the current heading level and policy. |
| **Set Generation Mode** | Select research, general, or job-hunting notes. |
| **Set Target Policy** | Select which heading sections are eligible. |
| **Delete Diagnostic Log** | Delete only the extension-owned failure log. |
| **Report a Bug on GitHub** | Open a draft with steps to reproduce, expected behavior and actual behavior. |
| **Request a Feature on GitHub** | Open a draft describing your goal and the feature you would like. |

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `codexNoteHelper.mode` | `research` | Generation profile. |
| `codexNoteHelper.fillPolicy` | `emptyOnly` | Eligible heading sections. |
| `codexNoteHelper.researchField` | empty | Optional research context. |
| `codexNoteHelper.outputLanguage` | English or Japanese UI default | Requested output language. |
| `codexNoteHelper.noteStyle` | empty | Optional style instruction. |
| `codexNoteHelper.headingLevel` | `1` | Preferred level for batches and the target list, H1–H6. |
| `codexNoteHelper.showCodeLens` | `true` | Show actions above headings. Requires VS Code's `editor.codeLens` setting. |
| `codexNoteHelper.codexCommand` | `codex` | Machine-scoped executable name or absolute path. |
| `codexNoteHelper.allowBundledCodexFromOpenAIExtension` | `false` | Allow the official extension bundle only after explicit opt-in. |
| `codexNoteHelper.enableWebSearch` | `false` | Allow additional network search for source verification. |
| `codexNoteHelper.showCodexProgress` | `true` | Show bounded fixed-stage progress. |
| `codexNoteHelper.timeoutSeconds` | `300` | Stop after 30–1800 seconds. |
| `codexNoteHelper.maxTargetHeadings` | `25` | Maximum targets in one run. |
| `codexNoteHelper.maxInputCharacters` | `500000` | Character limit for both the active note and the final CLI input. |
| `codexNoteHelper.maxOutputBytes` | `1048576` | Maximum captured CLI output. |
| `codexNoteHelper.confirmBeforeRun` | `always` | Review the exact input before sending. Machine-scoped. Skipped reviews omit parent titles. |
| `codexNoteHelper.ignoreCodexUserConfiguration` | `true` | Run with `--ignore-user-config` while retaining CLI authentication. |
| `codexNoteHelper.applySaveBehavior` | `leaveUnsaved` | Leave applied edits unsaved, or save only if the note was clean immediately before Apply. VS Code Auto Save still applies. |

English VS Code uses `English` as the output-language default; the Japanese
catalog uses `Japanese`. An explicit user or workspace setting always wins.

## Troubleshooting

### Codex CLI was not found

Run **Choose Codex CLI Source**. `PATH` is recommended. When the official OpenAI
extension contains a bundled CLI, the error action can open its dedicated
setting; the extension never enables that fallback automatically. Every source
still goes through real-path checks, SHA-256 fingerprint consent, and a
compatibility probe.

### Apply or Discard disappeared

The proposal remains pending. Use the status-bar item, **Review Pending
Changes**, **Apply Pending Changes**, or **Discard Pending Changes**. Editing,
closing, or reopening the source note invalidates the proposal instead of
applying stale content.

### Diagnostics failed

The Diagnostics output shows a bounded reason code and remediation without raw
paths, note text, prompts, model output, stdout, stderr, or stack traces. The
extension-owned failure log can be opened from the error action and deleted with
**Delete Diagnostic Log**.

## Bug reports and feature requests

Press `F1`, search for `Codex Notes` and choose **Report a Bug on GitHub** or
**Request a Feature on GitHub**. Both work without an open note or a configured
Codex CLI. If the browser fails to open, choose **Copy issue link** and paste
it into your browser.

Edit the draft title and body on GitHub. **Issues are public.** Only submit
after checking the contents. Neither command posts an issue automatically.
Bug drafts include the extension version. The extension attaches no notes,
paths, settings or logs. Use synthetic examples and omit prompts, raw output
and credentials. For vulnerabilities, follow the
[security reporting instructions](SECURITY.md#reporting-a-vulnerability).

## Documentation and support

- [日本語README](README.ja.md)
- [Security and privacy](SECURITY.md)
- [Changelog](CHANGELOG.md)
- [Contributing and release verification](CONTRIBUTING.md)
- [Issue tracker](https://github.com/trinitrotorol/codex-note-helper/issues)

## License

[MIT](LICENSE)
