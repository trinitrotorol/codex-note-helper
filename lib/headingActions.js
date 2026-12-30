"use strict";

const { randomUUID } = require("node:crypto");
const { getHeadingStates } = require("./noteParser");
const { isSupportedDocumentScheme } = require("./settings");

// A CodeLens click can arrive after an edit, a tab switch or a close/reopen
// that resets document.version. Never fall back to the cursor in that case.
// Commands receive only a short-lived identity and a line, never note text.
function createHeadingActions(vscode, t, getConfiguration, getDemo = () => undefined) {
  const changes = new vscode.EventEmitter();
  const snapshots = new WeakMap();
  const provider = {
    onDidChangeCodeLenses: changes.event,
    provideCodeLenses(document, token) {
      const demo = getDemo(document);
      if (
        token.isCancellationRequested || !vscode.workspace.isTrusted ||
        document.isClosed || (!demo && !isSupportedDocumentScheme(document.uri.scheme)) ||
        document.languageId !== "markdown"
      ) {
        return [];
      }
      let sections;
      try {
        const options = demo?.options || getConfiguration(document);
        if (!options.showCodeLens) {
          return [];
        }
        const text = document.getText();
        if (text.length > options.maxInputCharacters) {
          return [];
        }
        sections = getHeadingStates(text, options.fillPolicy);
      } catch (_error) {
        // An incomplete fence or marker is normal during typing. Explicit
        // commands report validation errors. Background parsing stays silent.
        return [];
      }
      let snapshot = snapshots.get(document);
      if (!snapshot || snapshot.version !== document.version) {
        snapshot = { version: document.version, key: randomUUID() };
        snapshots.set(document, snapshot);
      }
      const lenses = [];
      for (const section of sections) {
        if (token.isCancellationRequested) {
          return [];
        }
        if ((demo && !demo.supports(section)) || (!section.eligible && !section.hasGenerated)) {
          continue;
        }
        const line = section.lineIndex;
        const start = new vscode.Position(line, 0);
        const range = new vscode.Range(start, start);
        const add = (command, title, tooltip) => {
          lenses.push(new vscode.CodeLens(range, {
            command, title, tooltip,
            arguments: [{ key: snapshot.key, line }]
          }));
        };
        if (section.eligible) {
          add(
            "codexNoteHelper.generateCurrentHeading",
            demo ? t("Preview sample") : section.hasGenerated ? t("Regenerate") : t("Generate with Codex"),
            t("Generate a proposal for this heading and review the diff.")
          );
        }
        if (section.hasGenerated) {
          add(
            "codexNoteHelper.toggleHeadingLock",
            section.locked ? t("Unlock draft") : t("Lock draft"),
            section.locked
              ? t("Allow this draft to be regenerated.")
              : t("Protect this draft from individual and batch updates.")
          );
        }
      }
      return lenses;
    }
  };

  return {
    register(context) {
      context.subscriptions.push(
        changes,
        vscode.languages.registerCodeLensProvider(
          [
            { language: "markdown", scheme: "file" },
            { language: "markdown", scheme: "vscode-remote" },
            { language: "markdown", scheme: "untitled" }
          ],
          provider
        )
      );
    },
    refresh() {
      changes.fire();
    },
    resolveLine(editor, anchor) {
      if (anchor === undefined) {
        return editor.selection.active.line;
      }
      const snapshot = snapshots.get(editor.document);
      if (
        !snapshot || snapshot.version !== editor.document.version ||
        !anchor || anchor.key !== snapshot.key ||
        !Number.isInteger(anchor.line) || anchor.line < 0
      ) {
        vscode.window.showWarningMessage(
          t("This heading action is out of date. Try again in the original note.")
        );
        return undefined;
      }
      return anchor.line;
    }
  };
}

module.exports = { createHeadingActions };
