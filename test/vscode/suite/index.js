"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const vscode = require("vscode");

const extensionId = "trinitrotorol.codex-note-helper";
const publicCommands = [
  "codexNoteHelper.startDemo",
  "codexNoteHelper.fillWithCodex",
  "codexNoteHelper.generateCurrentHeading",
  "codexNoteHelper.generateMissingHeadings",
  "codexNoteHelper.toggleHeadingLock",
  "codexNoteHelper.cancelRun",
  "codexNoteHelper.reopenPendingReview",
  "codexNoteHelper.applyPendingReview",
  "codexNoteHelper.selectReviewHeadings",
  "codexNoteHelper.discardPendingReview",
  "codexNoteHelper.listTargetHeadings",
  "codexNoteHelper.deleteFailureLog",
  "codexNoteHelper.setMode",
  "codexNoteHelper.setFillPolicy",
  "codexNoteHelper.runDiagnostics",
  "codexNoteHelper.chooseCliSource",
  "codexNoteHelper.reportBug",
  "codexNoteHelper.requestFeature"
];

async function verifyFeedbackLinks(extension) {
  // Exercise the installed code with VS Code's real URI conversion. Keep
  // external navigation out of the test, including on CI.
  const { openFeedback } = require(path.join(extension.extensionPath, "lib", "feedback.js"));
  const ja = require(path.join(extension.extensionPath, "l10n", "bundle.l10n.ja.json"));
  const links = [];
  const host = {
    Uri: vscode.Uri,
    env: {
      async openExternal(uri) {
        assert.ok(uri instanceof vscode.Uri);
        links.push(new URL(encodeURI(uri.toString(true))));
        return true;
      }
    }
  };
  await openFeedback(host, (key) => ja[key], "bug");
  await openFeedback(host, (key) => ja[key], "feature");
  assert.equal(links.length, 2);
  for (const link of links) {
    assert.equal(link.origin + link.pathname, extension.packageJSON.bugs.url + "/new");
    assert.deepEqual([...link.searchParams.keys()], ["title", "body"]);
    assert.match(link.searchParams.get("body"), /公開されます。.*\n\n\*\*/su);
  }
  assert.equal(links[0].searchParams.get("title").trim(), "[不具合]");
  assert.match(links[0].searchParams.get("body"), /再現手順\*\*\n1\./u);
  assert.equal(links[1].searchParams.get("title").trim(), "[機能要望]");
  assert.match(links[1].searchParams.get("body"), /どんな機能/u);
}

async function verifyHeadingActions(extension, workspacePath, runtime) {
  const uri = vscode.Uri.file(path.join(workspacePath, "headings.md"));
  const document = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(document, { preview: false });
  const before = document.getText();
  async function getActions() {
    const lenses = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", uri, 100);
    return lenses.filter((lens) => lens.command?.command.startsWith("codexNoteHelper."));
  }
  const actions = await getActions();
  assert.deepEqual(
    actions.filter((lens) => lens.command.command.endsWith(".generateCurrentHeading"))
      .map((lens) => lens.range.start.line),
    [2, 4, 6],
    "Both repeated headings and the existing draft should have an action."
  );
  const lock = actions.find((lens) => lens.command.command.endsWith(".toggleHeadingLock"));
  assert.ok(lock);
  assert.equal(lock.range.start.line, 6);
  // The cursor is elsewhere. The real CodeLens argument must still address
  // the original heading. Locking a hand edit should be a single undo step.
  editor.selection = new vscode.Selection(2, 0, 2, 0);
  await vscode.commands.executeCommand(lock.command.command, ...lock.command.arguments);
  assert.ok(document.getText().includes(" locked -->"));
  assert.equal(document.getText().replace(" locked -->", " -->"), before);
  const lockedActions = (await getActions()).filter((lens) => lens.range.start.line === 6);
  assert.equal(lockedActions.length, 1);
  assert.equal(lockedActions[0].command.command, "codexNoteHelper.toggleHeadingLock");
  await vscode.commands.executeCommand("undo");
  assert.equal(document.getText(), before);
  assert.equal(document.isDirty, false);

  const parser = require(path.join(extension.extensionPath, "lib", "noteParser.js"));
  const headings = parser.findTargetHeadingSections(before, 2);
  const proposal = parser.applyGeneratedSectionUpdates(before, headings,
    headings.map(({ id }, index) => ({ id, content: `Synthetic proposal ${index}` })));
  const one = parser.selectHeadingUpdates(before, proposal, [headings[1].id]);
  await runtime.applyProposedEdits(document, before, document.version, one);
  assert.equal(document.getText(), one.text);
  assert.match(document.getText(), /Synthetic proposal 1/u);
  assert.doesNotMatch(document.getText(), /Synthetic proposal 0/u);
  assert.equal(parser.findTargetHeadingSections(document.getText(), 2).length, 1);
  await vscode.commands.executeCommand("undo");
  assert.equal(document.getText(), before);
  assert.equal(document.isDirty, false);
}

const allTabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs);

// A command can resolve before the extension host receives its tab update.
async function waitForTab(matches, description) {
  const deadline = Date.now() + 15000;
  do {
    const tab = allTabs().find(matches);
    if (tab) return tab;
    await new Promise((resolve) => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  assert.fail(`Missing ${description}. Open views: ${allTabs().map((tab) => tab.input?.viewType || "editor")}`);
}

async function verifyOfflineDemo() {
  const closed = vscode.commands.executeCommand("codexNoteHelper.startDemo");
  const panel = await waitForTab((tab) => tab.input?.viewType?.includes("codexNoteHelper.request"),
    "the offline input review");
  const demo = vscode.workspace.textDocuments.find(
    (document) => document.isUntitled && document.languageId === "markdown" &&
      document.getText().includes("# Transformer notes")
  );
  assert.ok(demo, "The demo must use a new untitled document.");
  const before = demo.getText();
  assert.match(before, / locked -->/);
  const actions = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", demo.uri, 100);
  const previews = actions.filter((lens) => lens.command?.command === "codexNoteHelper.generateCurrentHeading");
  assert.equal(previews.length, 2);
  assert.ok(previews.every((lens) => lens.command.title === "Preview sample"));
  assert.ok(await vscode.window.tabGroups.close(panel, true));
  await closed;
  assert.equal(demo.getText(), before);
  await vscode.window.showTextDocument(demo, { preview: false, viewColumn: vscode.ViewColumn.One });
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
}

async function run() {
  const extension = vscode.extensions.getExtension(extensionId);
  assert.ok(extension, `${extensionId} was not installed from the VSIX.`);
  assert.equal(extension.packageJSON.version, process.env.CNH_EXPECTED_VERSION);
  assert.equal(extension.packageJSON.main, "./extension.js");
  assert.equal(
    path.resolve(extension.extensionPath) === path.resolve(__dirname, "..", "..", ".."),
    false,
    "The test must activate the installed VSIX, not the source checkout."
  );

  await extension.activate();
  assert.equal(extension.isActive, true);
  assert.equal(extension.packageJSON.pricing, "Free");
  assert.equal(extension.packageJSON.contributes.walkthroughs.length, 1);

  const outputLanguage = vscode.workspace
    .getConfiguration("codexNoteHelper")
    .inspect("outputLanguage");
  assert.ok(outputLanguage, "The packaged output-language setting is missing.");
  assert.equal(
    outputLanguage.defaultValue,
    "English",
    "The English extension host must resolve the localized default."
  );

  const registeredCommands = await vscode.commands.getCommands(true);
  for (const command of publicCommands) {
    assert.equal(
      registeredCommands.includes(command),
      true,
      `Missing packaged command: ${command}`
    );
  }
  await verifyFeedbackLinks(extension);
  assert.equal(vscode.workspace.getConfiguration("codexNoteHelper").inspect("confirmBeforeRun").defaultValue, "always");
  await verifyOfflineDemo();

  const workspacePath = process.env.CNH_TEST_WORKSPACE;
  assert.ok(workspacePath, "CNH_TEST_WORKSPACE was not provided.");
  const noteUri = vscode.Uri.file(path.join(workspacePath, "filled.md"));
  const document = await vscode.workspace.openTextDocument(noteUri);
  await vscode.window.showTextDocument(document, { preview: true });
  const before = document.getText();

  await vscode.commands.executeCommand("codexNoteHelper.listTargetHeadings");
  await vscode.commands.executeCommand("codexNoteHelper.cancelRun");

  assert.equal(document.getText(), before);
  assert.equal(document.isDirty, false);

  const sourceViewColumn = vscode.window.activeTextEditor.viewColumn;
  await vscode.commands.executeCommand("markdown.showPreviewToSide");
  const isMarkdownPreview = (tab) => tab.input?.viewType?.toLowerCase().includes("markdown");
  await waitForTab(isMarkdownPreview, "Markdown preview");
  const markdownPreviewTabs = allTabs().filter(isMarkdownPreview);
  assert.ok(markdownPreviewTabs.some((tab) => tab.group.viewColumn !== sourceViewColumn),
    "Markdown preview must open beside the note.");
  await vscode.window.showTextDocument(document, {
    preserveFocus: false,
    preview: false,
    viewColumn: sourceViewColumn
  });

  const beforeUri = vscode.Uri.file(path.join(workspacePath, "before.md"));
  const proposedUri = vscode.Uri.file(path.join(workspacePath, "proposed.md"));
  await vscode.commands.executeCommand(
    "vscode.diff",
    beforeUri,
    proposedUri,
    "Codex Note Helper packaged apply test",
    { preview: true, viewColumn: vscode.ViewColumn.Beside }
  );
  assert.equal(document.isClosed, false, "The preview note must remain open beside the diff.");
  const activeTabBeforeApply = vscode.window.tabGroups.activeTabGroup.activeTab;
  const sourceTabs = () =>
    allTabs()
      .filter(
        (tab) =>
          tab.input &&
          tab.input.uri &&
          tab.input.uri.toString() === noteUri.toString()
      );
  const sourceTabsBeforeApply = sourceTabs();
  assert.equal(sourceTabsBeforeApply[0].group.viewColumn, sourceViewColumn);
  const packagedRuntime = require(path.join(extension.extensionPath, "extension.js"));
  const insertion = "<!-- packaged-apply-test -->" +
    (document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n");
  await packagedRuntime.applyProposedEdits(document, before, document.version, {
    edits: [{ start: 0, end: 0, replacement: insertion }],
    text: insertion + before,
    updatedCount: 1
  });
  assert.equal(document.getText(), insertion + before);
  assert.equal(document.isDirty, true);
  assert.equal(
    vscode.window.tabGroups.activeTabGroup.activeTab,
    activeTabBeforeApply,
    "Apply must not change the active tab or editor group."
  );
  assert.equal(
    sourceTabs().length,
    sourceTabsBeforeApply.length,
    "Apply must not open another raw Markdown editor."
  );
  await packagedRuntime.closeGeneratedDiff({
    originalUri: beforeUri,
    proposedUri
  });
  assert.equal(
    allTabs().some(
      (tab) =>
        tab.input &&
        tab.input.original &&
        tab.input.modified &&
        tab.input.original.toString() === beforeUri.toString() &&
        tab.input.modified.toString() === proposedUri.toString()
    ),
    false,
    "Review completion must close the exact generated diff."
  );
  assert.ok(
    markdownPreviewTabs.every((tab) => allTabs().includes(tab)),
    "Closing the generated diff must preserve the Markdown preview."
  );
  await vscode.window.showTextDocument(document, {
    preserveFocus: false,
    preview: false,
    viewColumn: sourceViewColumn
  });
  await vscode.commands.executeCommand("undo");
  assert.equal(document.getText(), before);
  assert.equal(document.isDirty, false);
  await verifyHeadingActions(extension, workspacePath, packagedRuntime);
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
}

module.exports = { run };
