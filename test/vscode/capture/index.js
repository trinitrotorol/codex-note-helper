"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");

const EXTENSION_ID = "trinitrotorol.codex-note-helper";
const POLL_INTERVAL_MS = 50;
const STAGE_TIMEOUT_MS = 45_000;

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function controlDirectory() {
  const value = process.env.CNH_DEMO_CONTROL_DIR;
  assert.ok(value && path.isAbsolute(value), "CNH_DEMO_CONTROL_DIR is required.");
  return value;
}

async function writeStage(stage) {
  const directory = controlDirectory();
  const destination = path.join(directory, `${stage}.ready.json`);
  const temporary = `${destination}.tmp`;
  await fs.promises.writeFile(
    temporary,
    `${JSON.stringify({ stage })}\n`,
    { encoding: "utf8", flag: "wx" }
  );
  await fs.promises.rename(temporary, destination);
}

async function waitFor(check, label, timeoutMs = STAGE_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await delay(POLL_INTERVAL_MS);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

async function waitForGate(gate) {
  const gatePath = path.join(controlDirectory(), `${gate}.go`);
  await waitFor(
    async () => Boolean(await fs.promises.stat(gatePath, { throwIfNoEntry: false })),
    `capture gate '${gate}'`
  );
}

function allTabs() {
  return vscode.window.tabGroups.all.flatMap((group) => group.tabs);
}

function isOwnedReviewTab(tab) {
  const input = tab && tab.input;
  return Boolean(
    input &&
      input.original &&
      input.modified &&
      input.original.scheme === "codex-note-helper-preview" &&
      input.modified.scheme === "codex-note-helper-preview"
  );
}

async function toggleFirstLock(document) {
  const lenses = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", document.uri, 100);
  const lock = lenses.find((lens) => lens.command?.command === "codexNoteHelper.toggleHeadingLock");
  assert.ok(lock);
  await vscode.commands.executeCommand(lock.command.command, ...lock.command.arguments);
}

async function runCapture() {
  for (const id of ["notifications.clearAll", "workbench.action.closeAllEditors",
    "workbench.action.closeSidebar", "workbench.action.closePanel",
    "workbench.action.closeAuxiliaryBar", "workbench.action.editorLayoutSingle"]) {
    await vscode.commands.executeCommand(id);
  }
  // Start with the real, installed command. Close its initial input review so
  // we can also show the native Lock action before reopening the selection.
  const opened = vscode.commands.executeCommand("codexNoteHelper.startDemo");
  const requestTab = () => allTabs().find((tab) => tab.input?.viewType?.includes("codexNoteHelper.request"));
  await waitFor(requestTab, "the offline review tab");
  await vscode.window.tabGroups.close(requestTab(), true);
  await opened;
  const document = vscode.workspace.textDocuments.find((doc) => doc.isUntitled && doc.getText().includes("Transformer notes"));
  assert.ok(document, "The sample did not open as a new unsaved note.");
  const original = document.getText();
  assert.match(original, / locked -->/);
  const editor = await vscode.window.showTextDocument(document, { preview: false, viewColumn: vscode.ViewColumn.One });
  editor.selection = new vscode.Selection(2, 0, 2, 0);
  await toggleFirstLock(document);
  assert.doesNotMatch(document.getText(), / locked -->/);
  await writeStage("01-edit");
  await waitForGate("lock");
  await toggleFirstLock(document);
  assert.equal(document.getText(), original);
  await writeStage("02-lock");
  await waitForGate("preview");
  const run = vscode.commands.executeCommand("codexNoteHelper.generateMissingHeadings");
  await waitFor(requestTab, "the heading selection");
  await writeStage("03-input");
  await waitFor(() => allTabs().some(isOwnedReviewTab), "the real proposal diff");
  await writeStage("04-review");
  await run;
  assert.equal(document.isDirty, true);
  assert.match(document.getText(), /Reuse keys and values/);
  assert.doesNotMatch(document.getText(), /A small model/);
  assert.ok(document.getText().startsWith(original.slice(0, original.indexOf("## KV cache"))));
  await vscode.window.showTextDocument(document, { preview: false, viewColumn: vscode.ViewColumn.One });
  await writeStage("08-applied");
  await waitForGate("finish");
  await vscode.commands.executeCommand("undo");
  assert.equal(document.getText(), original);
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
}

async function run() {
  assert.equal(process.env.CNH_DEMO_MODE, "capture");
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  assert.ok(extension);
  assert.equal(extension.packageJSON.version, process.env.CNH_DEMO_EXPECTED_VERSION);
  await extension.activate();
  try {
    await runCapture();
  } catch (error) {
    await writeStage("99-failed");
    throw error;
  }
}

module.exports = { run };
