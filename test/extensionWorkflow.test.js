"use strict";

const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const EXECUTABLE_KEY = "a".repeat(64);
const DEFAULT_TEXT = ["# Empty", "", "# Untouched", "keep", ""].join("\n");
const TEST_FILESYSTEM_ROOT = path.parse(process.cwd()).root;
const TEST_EXTENSION_PATH = path.join(TEST_FILESYSTEM_ROOT, "extension");
const TEST_STORAGE_PATH = path.join(TEST_FILESYSTEM_ROOT, "extension-storage");

function translate(message, ...args) {
  return args.reduce(
    (result, value, index) => result.replace(`{${index}}`, String(value)),
    message
  );
}

function createUri(parts) {
  return {
    ...parts,
    fsPath: parts.fsPath || parts.path || "",
    toString() {
      return `${this.scheme || "file"}:${this.path || this.fsPath || ""}`;
    }
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

async function settleWithin(promise, milliseconds = 500) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("operation did not settle in time")),
          milliseconds
        );
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function waitForCondition(predicate, attempts = 50) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail("condition was not reached in time");
}

function structuredStdout(markdown = "Generated paragraph.") {
  return [
    JSON.stringify({
      type: "item.completed",
      item: {
        type: "agent_message",
        text: JSON.stringify({
          updates: (Array.isArray(markdown) ? markdown : [markdown]).map(
            (text, targetIndex) => ({ targetIndex, markdown: text })
          ),
          warnings: []
        })
      }
    }),
    JSON.stringify({ type: "turn.completed" })
  ].join("\n");
}

function createDocument(
  initialText = DEFAULT_TEXT,
  fsPath = path.join(path.parse(process.cwd()).root, "notes", "example.md"),
  uriPath = "/notes/example.md"
) {
  let text = initialText;
  const document = {
    isClosed: false,
    isDirty: false,
    languageId: "markdown",
    uri: createUri({
      scheme: "file",
      path: uriPath,
      fsPath
    }),
    version: 1,
    getText() {
      return text;
    },
    positionAt(offset) {
      return { offset };
    },
    replaceText(nextText) {
      text = nextText;
      this.isDirty = true;
      this.version += 1;
    }
  };
  return document;
}

function createWorkflowHarness(options = {}) {
  const extensionPath = require.resolve("../extension");
  const commands = new Map();
  const executedCommands = [];
  const diffCalls = [];
  const editCalls = [];
  const saveCalls = [];
  const showTextDocumentCalls = [];
  const workspaceEditCalls = [];
  const closedTabCalls = [];
  const resolverCalls = [];
  const informationMessages = [];
  const warningMessages = [];
  const errorMessages = [];
  const diagnostics = [];
  const failureLogs = [];
  const runProcessCalls = [];
  const configUpdates = [];
  const contextKeys = new Map();
  const inputPanels = [];
  const inputOpened = createDeferred();
  const quickPickCalls = [];
  const statusBarItems = [];
  const statusMessages = [];
  const quickPickSelections = [...(options.quickPickSelections || [])];
  const editorsByDocument = new Map();
  const reviewCountWaiters = [];
  let contentProvider;
  let codeLensProvider;
  const document = createDocument(options.text, options.documentFsPath);
  const reviewStarted = createDeferred();
  const reviewDecision = createDeferred();
  const resolverStarted = createDeferred();
  const resolverDecision = createDeferred();
  let changeDocumentListener;
  let closeDocumentListener;
  let changeConfigurationListener;
  let activeTextEditorListener;
  const errorDecision = createDeferred();
  const successDecision = createDeferred();
  let editAttempt = 0;
  let reviewCount = 0;
  let saveAttempt = 0;
  let showTextDocumentAttempt = 0;
  let tabGroupsState = [];

  class Range {
    constructor(start, end) {
      this.start = start;
      this.end = end;
    }
  }

  class Position {
    constructor(line, character) {
      this.line = line;
      this.character = character;
    }
  }

  class Selection extends Range {}

  class WorkspaceEdit {
    constructor() {
      this.operations = [];
    }

    replace(uri, range, replacement) {
      this.operations.push({ range, replacement, uri });
    }

    entries() {
      const editsByUri = new Map();
      for (const operation of this.operations) {
        const key = operation.uri.toString();
        if (!editsByUri.has(key)) {
          editsByUri.set(key, { edits: [], uri: operation.uri });
        }
        editsByUri.get(key).edits.push({
          newText: operation.replacement,
          range: operation.range
        });
      }
      return [...editsByUri.values()].map(({ edits, uri }) => [uri, edits]);
    }
  }

  function createEditor(targetDocument, viewColumn = 1) {
    const targetEditor = {
      document: targetDocument,
      selection: { active: new Position(0, 0) },
      edit: async (callback, editOptions) => {
        const replacements = [];
        callback({
          replace(range, replacement) {
            replacements.push({ range, replacement });
          }
        });
        editCalls.push({
          document: targetDocument,
          options: editOptions,
          replacements
        });
        const configuredResult = Array.isArray(options.editorEditResults)
          ? options.editorEditResults[
              Math.min(editAttempt, options.editorEditResults.length - 1)
            ]
          : options.editorEditResult;
        editAttempt += 1;
        if (configuredResult === false) {
          return false;
        }

        let updatedText = targetDocument.getText();
        for (const operation of [...replacements].sort(
          (left, right) => right.range.start.offset - left.range.start.offset
        )) {
          updatedText =
            updatedText.slice(0, operation.range.start.offset) +
            operation.replacement +
            updatedText.slice(operation.range.end.offset);
        }
        targetDocument.replaceText(updatedText);
        return true;
      },
      revealRange() {},
      viewColumn
    };
    editorsByDocument.set(targetDocument, targetEditor);
    return targetEditor;
  }

  document.isDirty = options.documentInitiallyDirty === true;
  document.save = async () => {
    saveCalls.push({ document });
    const configuredResult = Array.isArray(options.documentSaveResults)
      ? options.documentSaveResults[
          Math.min(saveAttempt, options.documentSaveResults.length - 1)
        ]
      : options.documentSaveResult;
    saveAttempt += 1;
    if (configuredResult instanceof Error) {
      throw configuredResult;
    }
    if (configuredResult === false) {
      return false;
    }
    if (typeof options.afterDocumentSave === "function") {
      await options.afterDocumentSave(document);
    }
    if (!options.documentDirtyAfterSave) {
      document.isDirty = false;
    }
    return true;
  };

  const editor = createEditor(document, options.sourceViewColumn || 1);

  const configValues = {
    allowBundledCodexFromOpenAIExtension: false,
    codexCommand: "codex",
    confirmBeforeRun: "never",
    enableWebSearch: false,
    fillPolicy: "emptyOnly",
    headingLevel: 1,
    ignoreCodexUserConfiguration: true,
    maxInputCharacters: 100000,
    maxOutputBytes: 65536,
    maxTargetHeadings: 25,
    mode: "general",
    noteStyle: "brief",
    outputLanguage: "Japanese",
    researchField: "",
    showCodexProgress: false,
    timeoutSeconds: 30,
    applySaveBehavior: "leaveUnsaved",
    ...options.configuration
  };
  const explicitlyConfiguredValues = new Set(
    Object.keys(options.configuration || {})
  );

  const workspace = {
    async openTextDocument({ content, language }) {
      const name = "Untitled-" + workspace.textDocuments.length;
      const note = createDocument(content, name, name);
      note.uri.scheme = "untitled";
      note.languageId = language;
      note.isDirty = true;
      createEditor(note);
      workspace.textDocuments.push(note);
      return note;
    },
    async applyEdit(workspaceEdit) {
      workspaceEditCalls.push(workspaceEdit);
      const failureLimit = options.workspaceApplyEditFailures || 0;
      const configuredResult = Array.isArray(options.workspaceApplyEditResults)
        ? options.workspaceApplyEditResults[
            Math.min(editAttempt, options.workspaceApplyEditResults.length - 1)
          ]
        : Array.isArray(options.editorEditResults)
          ? options.editorEditResults[
              Math.min(editAttempt, options.editorEditResults.length - 1)
            ]
          : options.workspaceApplyEditResult ?? options.editorEditResult;
      editAttempt += 1;
      if (editAttempt <= failureLimit) {
        throw new Error("workspace edit unavailable");
      }
      if (configuredResult instanceof Error) {
        throw configuredResult;
      }

      const operations = workspaceEdit.operations || [];
      const operationsByDocument = new Map();
      for (const operation of operations) {
        const targetDocument = workspace.textDocuments.find(
          (candidate) => candidate.uri.toString() === operation.uri.toString()
        );
        assert.ok(targetDocument, "workspace edits must target an open document");
        if (!operationsByDocument.has(targetDocument)) {
          operationsByDocument.set(targetDocument, []);
        }
        operationsByDocument.get(targetDocument).push(operation);
      }
      for (const [targetDocument, replacements] of operationsByDocument) {
        editCalls.push({
          document: targetDocument,
          options: undefined,
          replacements: replacements.map(({ range, replacement }) => ({
            range,
            replacement
          }))
        });
      }
      if (configuredResult === false) {
        return false;
      }

      for (const [targetDocument, replacements] of operationsByDocument) {
        let updatedText = targetDocument.getText();
        for (const operation of [...replacements].sort(
          (left, right) => right.range.start.offset - left.range.start.offset
        )) {
          updatedText =
            updatedText.slice(0, operation.range.start.offset) +
            operation.replacement +
            updatedText.slice(operation.range.end.offset);
        }
        targetDocument.replaceText(updatedText);
        if (options.autoSaveAfterApply) {
          targetDocument.isDirty = false;
        }
      }
      return true;
    },
    isTrusted: true,
    textDocuments: [document],
    workspaceFolders: [],
    asRelativePath(uri) {
      return path.basename(uri.path);
    },
    getConfiguration(section, resource) {
      return {
        get(name, fallback) {
          return Object.prototype.hasOwnProperty.call(configValues, name)
            ? configValues[name]
            : fallback;
        },
        inspect(name) {
          return {
            defaultValue: undefined,
            globalValue: explicitlyConfiguredValues.has(name)
              ? configValues[name]
              : undefined
          };
        },
        async update(name, value, target) {
          configValues[name] = value;
          explicitlyConfiguredValues.add(name);
          configUpdates.push({ name, resource, section, target, value });
          if (typeof options.afterConfigurationUpdate === "function") {
            await options.afterConfigurationUpdate({
              configValues,
              name,
              target,
              value
            });
          }
          if (changeConfigurationListener) {
            changeConfigurationListener({
              affectsConfiguration(key) {
                return key === `${section}.${name}`;
              }
            });
          }
        }
      };
    },
    getWorkspaceFolder() {
      return undefined;
    },
    onDidChangeTextDocument(listener) {
      changeDocumentListener = listener;
      return { dispose() {} };
    },
    onDidCloseTextDocument(listener) {
      closeDocumentListener = listener;
      return { dispose() {} };
    },
    onDidChangeConfiguration(listener) {
      changeConfigurationListener = listener;
      return { dispose() {} };
    },
    registerTextDocumentContentProvider(_scheme, provider) {
      contentProvider = provider;
      return { dispose() {} };
    }
  };

  function closeSourceDocument() {
    document.isClosed = true;
    workspace.textDocuments = workspace.textDocuments.filter(
      (candidate) => candidate !== document
    );
    if (closeDocumentListener) {
      closeDocumentListener(document);
    }
  }

  const vscodeMock = {
    EventEmitter: class {
      listeners = new Set();
      event = (listener) => {
        this.listeners.add(listener);
        return { dispose: () => this.listeners.delete(listener) };
      };
      fire() { this.listeners.forEach((listener) => listener()); }
      dispose() { this.listeners.clear(); }
    },
    CodeLens: class {
      constructor(range, command) {
        this.range = range;
        this.command = command;
      }
    },
    CancellationTokenSource: class {
      token = { isCancellationRequested: false };
      cancel() { this.token.isCancellationRequested = true; }
      dispose() {}
    },
    languages: {
      registerCodeLensProvider(_selector, provider) {
        codeLensProvider = provider;
        return { dispose() {} };
      }
    },
    ConfigurationTarget: { Global: 1, WorkspaceFolder: 3 },
    Position,
    ProgressLocation: { Notification: 15 },
    Range,
    Selection,
    StatusBarAlignment: { Right: 2 },
    ViewColumn: { Beside: -2 },
    WorkspaceEdit,
    Uri: {
      from: createUri,
      joinPath(base, ...parts) {
        return createUri({
          scheme: base.scheme,
          path: path.join(base.path || base.fsPath, ...parts),
          fsPath: path.join(base.fsPath || base.path, ...parts)
        });
      },
      parse(value) {
        return createUri({
          scheme: String(value).split(":", 1)[0],
          path: String(value)
        });
      }
    },
    commands: {
      async executeCommand(id, ...args) {
        executedCommands.push({ args, id });
        const handler = commands.get(id);
        if (handler) {
          return handler(...args);
        }
        if (id === "vscode.diff") {
          diffCalls.push(args);
          if (options.failDiffNumber === diffCalls.length) {
            throw new Error("Diff could not be shown");
          }
        }
        if (id === "setContext") {
          contextKeys.set(args[0], args[1]);
        }
        return undefined;
      },
      registerCommand(id, handler) {
        commands.set(id, handler);
        return { dispose() {} };
      }
    },
    extensions: {
      getExtension(id) {
        return id === "openai.chatgpt" ? options.openAiExtension : undefined;
      }
    },
    env: { remoteName: undefined },
    l10n: { t: translate },
    window: {
      createWebviewPanel(type, title, column, webviewOptions) {
        const closed = new vscodeMock.EventEmitter();
        let receive;
        const views = [];
        const panel = {
          type, title, column, webviewOptions, views,
          disposed: false,
          onDidDispose: closed.event,
          dispose() {
            if (panel.disposed) return;
            panel.disposed = true;
            closed.fire();
          },
          webview: {
            onDidReceiveMessage(listener) {
              receive = listener;
              return { dispose() { receive = undefined; } };
            },
            set html(value) {
              panel.html = value;
              receive({ type: "ready" });
            },
            async postMessage(view) {
              views.push(view);
              inputOpened.resolve(panel);
              if (options.autoPreview) {
                queueMicrotask(() => panel.send("send"));
              }
              return true;
            }
          },
          send(type, value, revision = views.at(-1)?.revision) {
            return receive?.({ type, value, revision });
          }
        };
        inputPanels.push(panel);
        return panel;
      },
      activeTextEditor: editor,
      visibleTextEditors: [editor],
      setStatusBarMessage(message) {
        statusMessages.push(message);
        return { dispose() {} };
      },
      tabGroups: {
        get all() {
          return tabGroupsState;
        },
        async close(tabs, preserveFocus) {
          const requestedTabs = Array.isArray(tabs) ? [...tabs] : [tabs];
          closedTabCalls.push({ preserveFocus, tabs: requestedTabs });
          for (const group of tabGroupsState) {
            group.tabs = group.tabs.filter(
              (candidate) => !requestedTabs.includes(candidate)
            );
          }
          if (typeof options.duringTabClose === "function") {
            await options.duringTabClose(
              document,
              workspace,
              closeSourceDocument
            );
          }
          return options.tabCloseResult !== false;
        }
      },
      createStatusBarItem() {
        const item = {
          visible: false,
          dispose() {
            this.visible = false;
          },
          hide() {
            this.visible = false;
          },
          show() {
            this.visible = true;
          }
        };
        statusBarItems.push(item);
        return item;
      },
      createOutputChannel() {
        return {
          appendLine(line) {
            diagnostics.push(line);
          },
          clear() {},
          dispose() {},
          show() {}
        };
      },
      async showErrorMessage(message, ...actions) {
        errorMessages.push({ actions, message });
        if (options.deferErrorMessage) {
          return errorDecision.promise;
        }
        if (options.errorChoice) {
          return actions.find((action) => action === options.errorChoice);
        }
        return undefined;
      },
      async showInformationMessage(message, ...actions) {
        informationMessages.push({ actions, message });
        if (message.startsWith("Review the generated update")) {
          if (options.documentTransition === "closed") {
            document.isClosed = true;
          } else if (options.documentTransition === "reopened") {
            workspace.textDocuments = [
              createDocument(document.getText(), document.uri.fsPath)
            ];
          }
          reviewStarted.resolve();
          reviewCount += 1;
          for (const waiter of [...reviewCountWaiters]) {
            if (reviewCount >= waiter.count) {
              reviewCountWaiters.splice(reviewCountWaiters.indexOf(waiter), 1);
              waiter.resolve();
            }
          }
          if (options.deferReview) {
            return reviewDecision.promise;
          }
          if (options.reviewChoices) {
            return options.reviewChoices[reviewCount - 1];
          }
          if (options.reviewChoice === "dismiss") {
            return undefined;
          }
          return options.reviewChoice === "discard"
            ? actions.find((action) => action === "Discard")
            : actions.find((action) => action.startsWith("Apply "));
        }
        if (
          options.failSuccessNotification &&
          message.startsWith("Applied ")
        ) {
          throw new Error("notification unavailable");
        }
        if (options.deferSuccessNotification && message.startsWith("Applied ")) {
          return successDecision.promise;
        }
        return undefined;
      },
      async showTextDocument(openDocument, showOptions) {
        showTextDocumentCalls.push({ document: openDocument, options: showOptions });
        const failureLimit = options.showTextDocumentFailures || 0;
        showTextDocumentAttempt += 1;
        if (showTextDocumentAttempt <= failureLimit) {
          throw new Error("editor unavailable");
        }
        const targetEditor = editorsByDocument.get(openDocument);
        assert.ok(targetEditor, "the requested document must have an editor");
        if (showOptions && showOptions.viewColumn !== undefined) {
          targetEditor.viewColumn = showOptions.viewColumn;
        }
        if (!vscodeMock.window.visibleTextEditors.includes(targetEditor)) {
          vscodeMock.window.visibleTextEditors = [
            ...vscodeMock.window.visibleTextEditors,
            targetEditor
          ];
        }
        vscodeMock.window.activeTextEditor = targetEditor;
        if (activeTextEditorListener) {
          activeTextEditorListener(targetEditor);
        }
        return targetEditor;
      },
      async showQuickPick(items, quickPickOptions, token) {
        quickPickCalls.push({ items, options: quickPickOptions, token });
        const selection = quickPickSelections.length
          ? quickPickSelections.shift()
          : options.quickPickValue;
        if (!selection) {
          return undefined;
        }
        if (typeof selection === "function") {
          return selection(items);
        }
        if (Array.isArray(selection)) {
          return selection.map((index) => items[index]);
        }
        return items.find(
          (item) => item.value === selection || item.label === selection
        );
      },
      async showWarningMessage(message, ...actions) {
        warningMessages.push(message);
        if (
          options.failWarningNotification &&
          message.startsWith("Applied ")
        ) {
          throw new Error("warning notification unavailable");
        }
        if (options.warningChoice) {
          return actions.find((action) => action === options.warningChoice);
        }
        return undefined;
      },
      onDidChangeActiveTextEditor(listener) {
        activeTextEditorListener = listener;
        return { dispose() {} };
      },
      async withProgress(_progressOptions, operation) {
        return operation(
          { report() {} },
          { onCancellationRequested: () => ({ dispose() {} }) }
        );
      }
    },
    workspace
  };

  const state = new Map([
    ["privacyConsentVersion", 1],
    ["approvedExecutableFingerprints", [EXECUTABLE_KEY]]
  ]);
  const context = {
    extension: { packageJSON: require("../package.json") },
    extensionUri: createUri({
      scheme: "file",
      path: "/extension",
      fsPath: TEST_EXTENSION_PATH
    }),
    globalState: {
      get(key, fallback) {
        return state.has(key) ? state.get(key) : fallback;
      },
      async update(key, value) {
        state.set(key, value);
      }
    },
    globalStorageUri: createUri({
      scheme: "file",
      path: "/extension-storage",
      fsPath: TEST_STORAGE_PATH
    }),
    subscriptions: []
  };

  const dependencyMocks = new Map([
    [
      "./lib/cliProbe",
      { probeCodexCli: async () => ({ compatible: true, version: "test" }) }
    ],
    [
      "./lib/executableResolver",
      {
        async resolveCodexExecutable(resolveOptions) {
          resolverCalls.push(resolveOptions);
          resolverStarted.resolve(resolveOptions);
          if (options.deferExecutableResolution) {
            return resolverDecision.promise;
          }
          if (options.resolverError) {
            throw options.resolverError;
          }
          const executableKeys = options.executableKeys || [EXECUTABLE_KEY];
          const executableKey =
            executableKeys[Math.min(resolverCalls.length - 1, executableKeys.length - 1)];
          return {
            argsPrefix: [],
            command: "C:\\tools\\codex.exe",
            entryPath: "C:\\tools\\codex.exe",
            identity: { key: executableKey },
            source: "absolute"
          };
        }
      }
    ],
    [
      "./lib/logStore",
      {
        async appendFailureLog(directory, entry) {
          failureLogs.push({ directory, entry });
        },
        async deleteFailureLog() {
          return true;
        },
        async getFailureLogInfo() {
          return { exists: false };
        }
      }
    ],
    [
      "./lib/processRunner",
      {
        async runProcess(runOptions) {
          runProcessCalls.push(runOptions);
          if (options.onCliRequest) await options.onCliRequest(runOptions);
          if (options.runResult === "forbidden-tool") {
            runOptions.onEvent({
              type: "item.started",
              item: { type: "command_execution" }
            });
          }
          if (options.runResult === "invalid-structured-output") {
            return {
              stderr: "",
              stdout: [
                JSON.stringify({
                  type: "item.completed",
                  item: { type: "agent_message", text: "not JSON" }
                }),
                JSON.stringify({ type: "turn.completed" })
              ].join("\n")
            };
          }
          return { stderr: "", stdout: structuredStdout(options.markdown) };
        }
      }
    ]
  ]);
  const fsMock = {
    lstatSync() {
      if (!options.bundledCandidateAvailable) {
        const error = new Error("not found");
        error.code = "ENOENT";
        throw error;
      }
      return {
        isFile: () => true,
        isSymbolicLink: () => false
      };
    },
    promises: {
      async mkdir() {},
      async unlink() {},
      async writeFile() {}
    }
  };

  const originalLoad = Module._load;
  let extension;
  Module._load = function load(request, parent, isMain) {
    if (parent && parent.filename === extensionPath) {
      if (request === "vscode") {
        return vscodeMock;
      }
      if (request === "node:fs") {
        return fsMock;
      }
      if (dependencyMocks.has(request)) {
        return dependencyMocks.get(request);
      }
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    delete require.cache[extensionPath];
    extension = require(extensionPath);
  } finally {
    Module._load = originalLoad;
  }
  extension.activate(context);

  return {
    addDocument(
      initialText = DEFAULT_TEXT,
      fsPath = path.join(path.parse(process.cwd()).root, "notes", "second.md"),
      uriPath = "/notes/second.md"
    ) {
      const addedDocument = createDocument(initialText, fsPath, uriPath);
      const addedEditor = createEditor(addedDocument);
      workspace.textDocuments.push(addedDocument);
      return { document: addedDocument, editor: addedEditor };
    },
    changeDocument(nextText = `${document.getText()}\nchanged`) {
      document.replaceText(nextText);
      changeDocumentListener({
        contentChanges: [{ rangeLength: 0, text: "changed" }],
        document
      });
    },
    changeConfiguration(name, value) {
      configValues[name] = value;
      explicitlyConfiguredValues.add(name);
      if (changeConfigurationListener) {
        changeConfigurationListener({
          affectsConfiguration(key) {
            return key === `codexNoteHelper.${name}`;
          }
        });
      }
    },
    signalNonContentDocumentChange() {
      changeDocumentListener({ contentChanges: [], document });
    },
    closeDocument() {
      closeSourceDocument();
    },
    commands,
    codeLensProvider,
    inputPanels,
    inputOpened: inputOpened.promise,
    lenses(target = document) {
      return codeLensProvider.provideCodeLenses(target, { isCancellationRequested: false });
    },
    click(lens) {
      return vscodeMock.commands.executeCommand(lens.command.command, ...lens.command.arguments);
    },
    closedTabCalls,
    configUpdates,
    configValues,
    contentProvider,
    contextKeys,
    context,
    diagnostics,
    diffCalls,
    document,
    editor,
    editCalls,
    errorMessages,
    executedCommands,
    extension,
    failureLogs,
    focusEditor(nextEditor) {
      vscodeMock.window.activeTextEditor = nextEditor;
      if (activeTextEditorListener) {
        activeTextEditorListener(nextEditor);
      }
    },
    informationMessages,
    quickPickCalls,
    rejectExecutableResolution(error) {
      resolverDecision.reject(error);
    },
    resolverCalls,
    resolverStarted: resolverStarted.promise,
    resolveExecutableResolution(value = {
      argsPrefix: [],
      command: "C:\\tools\\codex.exe",
      entryPath: "C:\\tools\\codex.exe",
      identity: { key: EXECUTABLE_KEY },
      source: "absolute"
    }) {
      resolverDecision.resolve(value);
    },
    resolveReview(choice = "Apply changes") {
      reviewDecision.resolve(choice);
    },
    resolveErrorMessage(choice) {
      errorDecision.resolve(choice);
    },
    resolveSuccessMessage(choice) {
      successDecision.resolve(choice);
    },
    selectQuickPick(value) {
      quickPickSelections.push(value);
    },
    reviewStarted: reviewStarted.promise,
    runProcessCalls,
    saveCalls,
    setDocumentDirty(value) {
      document.isDirty = value;
    },
    setVisibleEditors(editors) {
      vscodeMock.window.visibleTextEditors = [...editors];
    },
    setTabGroups(groups) {
      tabGroupsState = groups;
    },
    showTextDocumentCalls,
    statusBarItems,
    statusMessages,
    vscode: vscodeMock,
    warningMessages,
    waitForReviewCount(count) {
      if (reviewCount >= count) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        reviewCountWaiters.push({ count, resolve });
      });
    },
    workspaceEditCalls,
    workspace,
    async dispose() {
      await extension.deactivate();
      delete require.cache[extensionPath];
    }
  };
}

async function withHarness(options, operation) {
  const harness = createWorkflowHarness(options);
  try {
    return await operation(harness);
  } finally {
    await harness.dispose();
  }
}

function runCommand(harness, name, ...args) {
  return harness.vscode.commands.executeCommand(`codexNoteHelper.${name}`, ...args);
}

test("feedback commands open distinct, editable GitHub drafts without reading the note or invoking Codex", async () => {
  await withHarness({ text: "# Confidential note\n\nprivate contents" }, async (h) => {
    const links = [];
    h.vscode.Uri.parse = (value) => new URL(value);
    h.vscode.env.openExternal = async (uri) => {
      links.push(uri);
      return true;
    };
    h.document.getText = () => assert.fail("Feedback must not read a document");
    const untrusted = { url: "https://example.invalid", title: "private title", body: "private data" };
    await runCommand(h, "reportBug", untrusted);
    h.focusEditor(undefined);
    await runCommand(h, "requestFeature", untrusted);

    assert.equal(links.length, 2);
    for (const uri of links) {
      assert.equal(uri.origin + uri.pathname, "https://github.com/trinitrotorol/codex-note-helper/issues/new");
      assert.equal(uri.hash, "");
      assert.deepEqual([...uri.searchParams.keys()], ["title", "body"]);
      const body = uri.searchParams.get("body");
      assert.match(body, /This issue will be public/u);
      assert.match(body, /SECURITY\.md/u);
      assert.doesNotMatch(decodeURIComponent(uri.href), /private|Confidential|example\.invalid|example\.md|codex\.exe|extension-storage/u);
    }
    const [bug, feature] = links.map((link) => link.searchParams);
    assert.equal(bug.get("title").trim(), "[Bug]");
    assert.ok(bug.get("body").includes(`Codex Note Helper ${require("../package.json").version}`));
    assert.match(bug.get("body"), /Steps to reproduce.*\n1\. .*Expected behavior.*Actual behavior/su);
    assert.equal(feature.get("title").trim(), "[Feature request]");
    assert.match(feature.get("body"), /What are you trying to do.*How should the feature work/su);
    assert.doesNotMatch(feature.get("body"), /Steps to reproduce|Codex CLI/u);
    assert.deepEqual(h.errorMessages, []);
    assert.deepEqual(h.resolverCalls, []);
    assert.deepEqual(h.runProcessCalls, []);
    assert.deepEqual(h.workspaceEditCalls, []);
    assert.deepEqual(h.failureLogs, []);
  });
});

test("Japanese feedback drafts keep their localized titles, prompts and line breaks", async () => {
  await withHarness({}, async (h) => {
    const catalog = require("../l10n/bundle.l10n.ja.json");
    h.vscode.l10n.t = (message, ...args) => translate(catalog[message] || message, ...args);
    const links = [];
    h.vscode.env.openExternal = async (uri) => {
      links.push(new URL(uri.path).searchParams);
      return true;
    };
    await runCommand(h, "reportBug");
    await runCommand(h, "requestFeature");
    const [bug, feature] = links;
    assert.equal(bug.get("title").trim(), "[不具合]");
    assert.match(bug.get("body"), /公開されます。.*再現手順\*\*\n1\. .*期待した動作.*実際の動作/su);
    assert.equal(feature.get("title").trim(), "[機能要望]");
    assert.match(feature.get("body"), /公開されます。.*困っていますか？.*便利ですか？/su);
  });
});

test("a declined browser launch never overwrites the clipboard on dismissal", async () => {
  await withHarness({}, async (h) => {
    const writes = [];
    h.vscode.env.openExternal = async () => false;
    h.vscode.env.clipboard = { writeText: async (value) => writes.push(value) };
    await runCommand(h, "requestFeature");
    assert.equal(h.errorMessages.length, 1);
    assert.deepEqual(h.errorMessages[0].actions, ["Copy issue link"]);
    assert.deepEqual(writes, []);
  });
});

test("feedback can copy the original link on request and handles clipboard errors privately", async () => {
  await withHarness({ errorChoice: "Copy issue link" }, async (h) => {
    let target;
    const writes = [];
    h.vscode.env.openExternal = async (uri) => {
      target = uri.path;
      throw new Error("sensitive opener detail");
    };
    h.vscode.env.clipboard = { writeText: async (value) => writes.push(value) };
    await runCommand(h, "reportBug");
    assert.deepEqual(writes, [target]);
    assert.equal(new URL(target).searchParams.get("title").trim(), "[Bug]");
    assert.deepEqual(h.statusMessages, ["GitHub issue link copied."]);
    h.vscode.env.clipboard.writeText = async () => { throw new Error("sensitive clipboard detail"); };
    await runCommand(h, "requestFeature");
    assert.ok(h.errorMessages.at(-1).message.includes(require("../package.json").bugs.url));
    assert.doesNotMatch(JSON.stringify(h.errorMessages), /sensitive/u);
    assert.equal(h.statusMessages.length, 1);
    assert.deepEqual(h.failureLogs, []);
  });
});

function generationTargets(harness, index = 0) {
  const prompt = harness.runProcessCalls[index].input;
  return JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1)).targets;
}

test("a lens targets a duplicate heading, then locks and unlocks the edited draft locally", async () => {
  await withHarness({ text: "# Parent\n\n## Item\n\n## Item\n\n# Other\n" }, async (h) => {
    const actions = () => h.lenses().filter((item) => item.range.start.line === 4);
    const [lens] = actions();
    assert.equal(lens.command.title, "Generate with Codex");
    assert.doesNotMatch(JSON.stringify(lens.command.arguments), /Item|example.md|Parent/u);
    await h.click(lens);
    assert.equal(h.runProcessCalls.length, 1);
    assert.deepEqual(generationTargets(h), [{ targetIndex: 0, title: "Item", existingMarkdown: "\n" }]);
    assert.match(h.runProcessCalls[0].input, /heading at level 2 or above/u);
    assert.match(h.document.getText(), /## Item\n\n## Item\n\n<!--/u);
    assert.equal(h.configUpdates.length, 0);
    h.changeDocument(h.document.getText().replace("Generated paragraph.", "Edited by hand."));
    const edited = h.document.getText();
    assert.deepEqual(actions().map((item) => item.command.title), ["Regenerate", "Lock draft"]);
    await h.click(actions()[1]);
    assert.deepEqual(actions().map((item) => item.command.title), ["Unlock draft"]);
    assert.equal(h.document.getText().replace(" locked -->", " -->"), edited);
    h.editor.selection.active.line = 7;
    await runCommand(h, "generateCurrentHeading");
    assert.equal(h.runProcessCalls.length, 1);
    assert.equal(h.saveCalls.length, 0);
    await runCommand(h, "toggleHeadingLock");
    assert.equal(h.document.getText(), edited);
    assert.deepEqual(h.statusMessages, ["Codex draft locked.", "Codex draft unlocked."]);
    await runCommand(h, "generateCurrentHeading");
    assert.equal(h.runProcessCalls.length, 2);
    assert.match(generationTargets(h, 1)[0].existingMarkdown, /Edited by hand\./u);
    assert.doesNotMatch(h.runProcessCalls[1].input, /heading-[0-9a-f]{64}|# Other/u);
    assert.doesNotMatch(h.document.getText(), /Edited by hand\./u);
    assert.equal(h.diffCalls.length, 2);
    assert.equal(h.document.getText().match(/generated:start/gu).length, 1);
  });
});

test("stale lenses cannot follow a tab switch, reopened URI or document edit", async () => {
  await withHarness({ text: "# Original" }, async (h) => {
    const [lens] = h.lenses();
    const second = h.addDocument("# Second");
    h.focusEditor(second.editor);
    await h.click(lens);
    const reopened = h.addDocument("# Original", h.document.uri.fsPath, h.document.uri.path);
    h.focusEditor(reopened.editor);
    h.lenses(reopened.document);
    await h.click(lens);
    h.focusEditor(h.editor);
    h.changeDocument("# Changed");
    await h.click(lens);
    assert.equal(h.warningMessages.length, 3);
    assert.equal(h.resolverCalls.length, 0);
    assert.equal(h.editCalls.length, 0);
  });
});

test("heading actions honor trust, scheme, input bounds, malformed notes and lens setting", async () => {
  await withHarness({ text: "# Test" }, async (h) => {
    assert.equal(h.lenses().length, 1);
    h.workspace.isTrusted = false;
    assert.deepEqual(h.lenses(), []);
    await runCommand(h, "generateCurrentHeading");
    await runCommand(h, "toggleHeadingLock");
    h.workspace.isTrusted = true;
    h.document.uri.scheme = "git";
    assert.deepEqual(h.lenses(), []);
    await runCommand(h, "generateMissingHeadings");
    h.document.uri.scheme = "vscode-remote";
    assert.equal(h.lenses().length, 1);
    assert.deepEqual(h.codeLensProvider.provideCodeLenses(h.document, { isCancellationRequested: true }), []);
    h.changeConfiguration("maxInputCharacters", 1000);
    h.changeDocument("# Title\n" + " ".repeat(1000));
    assert.deepEqual(h.lenses(), []);
    h.changeDocument("# Test\n```");
    assert.deepEqual(h.lenses(), []);
    assert.equal(h.failureLogs.length, 0);
    h.changeDocument("# Test");
    h.changeConfiguration("maxInputCharacters", 100000);
    h.changeConfiguration("showCodeLens", false);
    assert.deepEqual(h.lenses(), []);
    assert.equal(h.runProcessCalls.length, 0);
    await runCommand(h, "generateCurrentHeading");
    assert.equal(h.runProcessCalls.length, 1);
  });
});

test("cursor and batch skip ineligible headings before CLI resolution", async () => {
  await withHarness({ text: "Preamble\n\n# Human\nKeep this." }, async (h) => {
    await runCommand(h, "generateCurrentHeading");
    h.editor.selection.active.line = 3;
    await runCommand(h, "generateCurrentHeading");
    await runCommand(h, "toggleHeadingLock");
    await runCommand(h, "generateMissingHeadings");
    assert.equal(h.resolverCalls.length, 0);
    assert.equal(h.editCalls.length, 0);
    assert.equal(h.informationMessages.length, 4);
  });
});

test("prior drafts never consume the default batch limit or the missing-only prompt", async () => {
  const parser = require("../lib/noteParser");
  const original = "# Existing\n\n".repeat(25);
  const targets = parser.findTargetHeadingSections(original);
  const filled = parser.applyGeneratedSectionUpdates(original, targets,
    targets.map(({ id }) => ({ id, content: "Private previous draft" }))).text;
  for (const [command, fillPolicy] of [
    ["fillWithCodex", "emptyOnly"], ["generateMissingHeadings", "appendAlways"]
  ]) {
    await withHarness({ text: filled + "\n# Added\n", configuration: { fillPolicy } }, async (h) => {
      await runCommand(h, command);
      assert.equal(h.runProcessCalls.length, 1);
      assert.deepEqual(generationTargets(h).map((item) => item.title), ["Added"]);
      assert.doesNotMatch(h.runProcessCalls[0].input, /Private previous draft|Existing/u);
      assert.ok(h.document.getText().startsWith(filled));
      await runCommand(h, command);
      assert.equal(h.runProcessCalls.length, 1);
      assert.equal(h.editCalls.length, 1);
    });
  }
});

const MULTI_DRAFT = {
  text: "# Same\n\n# Same\n\n# Last\n",
  markdown: ["First draft", "Second draft", "Last draft"],
  reviewChoice: "dismiss"
};

test("partial Apply previews only checked duplicate headings, saves once and ignores stale toasts", async () => {
  const oldToast = createDeferred();
  await withHarness({
    ...MULTI_DRAFT,
    reviewChoices: [oldToast.promise, undefined],
    configuration: { applySaveBehavior: "saveIfCleanBeforeApply" },
    quickPickSelections: [[1]]
  }, async (h) => {
    const pending = runCommand(h, "fillWithCodex");
    await settleWithin(h.reviewStarted);
    const [firstLeft, firstRight] = h.diffCalls[0];
    const previousTab = { input: { original: firstLeft, modified: firstRight } };
    h.setTabGroups([{ viewColumn: 3, tabs: [previousTab] }]);
    const preview = (uri) => h.contentProvider.provideTextDocumentContent(uri);
    assert.match(preview(firstRight), /First draft[\s\S]*Second draft[\s\S]*Last draft/u);
    assert.equal(h.contextKeys.get("codexNoteHelper.activeEditorHasMultiHeadingReview"), true);
    await runCommand(h, "toggleHeadingLock");
    assert.equal(h.editCalls.length, 0);
    await runCommand(h, "selectReviewHeadings", firstRight);
    await settleWithin(h.waitForReviewCount(2));
    const [left, right, title] = h.diffCalls[1];
    assert.equal(h.diffCalls[1][3].viewColumn, 3);
    assert.deepEqual(h.closedTabCalls[0].tabs, [previousTab]);
    assert.equal(preview(firstLeft), "");
    assert.equal(preview(firstRight), "");
    assert.equal(preview(left), MULTI_DRAFT.text);
    assert.match(title, /1 of 3/u);
    const reviewed = preview(right);
    assert.match(reviewed, /^# Same\n\n# Same\n\n<!--[\s\S]*Second draft/u);
    assert.doesNotMatch(reviewed, /First draft|Last draft/u);
    const [picker] = h.quickPickCalls;
    assert.equal(picker.options.canPickMany, true);
    assert.deepEqual(picker.items.map(item => item.description), ["line 1", "line 3", "line 5"]);
    assert.ok(picker.items.every(item => item.picked));
    oldToast.resolve("Apply 3 of 3");
    await new Promise((resolve) => setImmediate(resolve));
    await runCommand(h, "applyPendingReview", firstRight);
    assert.equal(h.editCalls.length, 0);
    assert.equal(h.document.getText(), MULTI_DRAFT.text);
    await runCommand(h, "reopenPendingReview", right);
    assert.equal(h.diffCalls.at(-1)[1], right);
    await runCommand(h, "applyPendingReview", left);
    await settleWithin(pending);
    assert.equal(h.document.getText(), reviewed);
    assert.equal(h.editCalls.length, 1);
    assert.equal(h.editCalls[0].replacements.length, 1);
    assert.equal(h.runProcessCalls.length, 1);
    assert.equal(h.saveCalls.length, 1);
    assert.ok(h.informationMessages.some(({ message }) =>
      message.startsWith("Applied 1 generated section") && message.includes("note is saved")));
    assert.equal(preview(right), "");
    assert.equal(h.contextKeys.get("codexNoteHelper.hasMultiHeadingReview"), false);
    assert.equal(h.errorMessages.length, 0);
  });
});

test("a pending selection can be revised, dismissed or cleared without losing any proposals", async () => {
  await withHarness({
    ...MULTI_DRAFT,
    reviewChoices: ["Choose headings…"],
    quickPickSelections: [[1], undefined, [], [2, 0]]
  }, async (h) => {
    const pending = runCommand(h, "fillWithCodex");
    await settleWithin(h.waitForReviewCount(2));
    assert.equal(h.diffCalls.length, 2);
    for (const expectedCount of [3, 4, 5]) {
      await runCommand(h, "selectReviewHeadings");
      await settleWithin(h.waitForReviewCount(expectedCount));
      const items = h.quickPickCalls.at(-1).items;
      assert.deepEqual(items.map(item => item.picked), [false, true, false]);
      assert.equal(h.editCalls.length, 0);
    }
    assert.equal(h.diffCalls.length, 3);
    const updated = h.contentProvider.provideTextDocumentContent(h.diffCalls.at(-1)[1]);
    assert.match(updated, /First draft[\s\S]*Last draft/u);
    assert.doesNotMatch(updated, /Second draft/u);
    await runCommand(h, "discardPendingReview");
    await settleWithin(pending);
    assert.equal(h.document.getText(), MULTI_DRAFT.text);
    assert.equal(h.runProcessCalls.length, 1);
    assert.equal(h.contentProvider.entries.size, 0);
  });
});

test("change, close or cancellation during selection removes the preview and cancels the picker", async () => {
  for (const operation of ["change", "close", "cancel"]) {
    const picker = createDeferred();
    await withHarness({ ...MULTI_DRAFT, quickPickSelections: [() => picker.promise] }, async (h) => {
      const pending = runCommand(h, "fillWithCodex");
      await settleWithin(h.reviewStarted);
      await runCommand(h, "selectReviewHeadings");
      await waitForCondition(() => h.quickPickCalls.length === 1);
      if (operation === "change") h.changeDocument();
      if (operation === "close") h.closeDocument();
      if (operation === "cancel") await runCommand(h, "cancelRun");
      await settleWithin(pending);
      assert.equal(h.quickPickCalls[0].token.isCancellationRequested, true);
      picker.resolve([h.quickPickCalls[0].items[0]]);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(h.editCalls.length, 0);
      assert.equal(h.contentProvider.entries.size, 0);
      assert.equal(h.contextKeys.get("codexNoteHelper.hasPendingReview"), false);
    });
  }
});

test("a failed selection preview retains the previous diff without any automatic edits", async () => {
  await withHarness({ ...MULTI_DRAFT, failDiffNumber: 2, quickPickSelections: [[2]] }, async (h) => {
    const pending = runCommand(h, "fillWithCodex");
    await settleWithin(h.reviewStarted);
    await runCommand(h, "selectReviewHeadings");
    await settleWithin(h.waitForReviewCount(2));
    assert.equal(h.errorMessages.length, 1);
    assert.equal(h.contentProvider.entries.size, 2);
    assert.equal(h.contentProvider.provideTextDocumentContent(h.diffCalls[1][1]), "");
    await runCommand(h, "reopenPendingReview");
    assert.equal(h.diffCalls.at(-1)[1], h.diffCalls[0][1]);
    await runCommand(h, "discardPendingReview");
    await settleWithin(pending);
    assert.equal(h.contentProvider.entries.size, 0);
    assert.equal(h.editCalls.length, 0);
  });
});

test("partial Apply can be retried without expanding the selection or regenerating", async () => {
  await withHarness({
    ...MULTI_DRAFT,
    quickPickSelections: [[2, 0]],
    reviewChoices: ["Choose headings…", "Apply 2 of 3"],
    workspaceApplyEditResults: [false, true]
  }, async (h) => {
    const pending = runCommand(h, "generateMissingHeadings");
    await waitForCondition(() => h.errorMessages.length === 1);
    assert.equal(h.document.getText(), MULTI_DRAFT.text);
    await runCommand(h, "applyPendingReview");
    await settleWithin(pending);
    assert.equal(h.runProcessCalls.length, 1);
    assert.equal(h.editCalls.length, 2);
    assert.ok(h.editCalls.every((call) => call.replacements.length === 2));
    assert.match(h.document.getText(), /First draft[\s\S]*Last draft/u);
    assert.doesNotMatch(h.document.getText(), /Second draft/u);
    assert.ok(h.informationMessages.some(({ message }) => message.startsWith("Applied 2")));
  });
});

test("public fill command previews a diff and applies only validated target ranges", async () => {
  await withHarness({}, async (harness) => {
    const originalText = harness.document.getText();
    await harness.vscode.commands.executeCommand("codexNoteHelper.fillWithCodex");

    assert.equal(harness.runProcessCalls.length, 1);
    assert.equal(harness.resolverCalls.length, 3);
    for (const resolverCall of harness.resolverCalls) {
      assert.ok(
        resolverCall.protectedDirectories.includes(
          path.dirname(harness.document.uri.fsPath)
        ),
        "the standalone note directory must be protected from executable discovery"
      );
    }
    assert.equal(
      harness.runProcessCalls[0].maxLineBytes,
      harness.runProcessCalls[0].maxOutputBytes
    );
    assert.ok(harness.runProcessCalls[0].timeoutMs > 0);
    assert.ok(harness.runProcessCalls[0].timeoutMs <= 30_000);
    assert.equal(harness.diffCalls.length, 1);
    assert.deepEqual(harness.diffCalls[0][3], {
      preview: true,
      viewColumn: -2
    });
    assert.equal(
      harness.contentProvider.provideTextDocumentContent(
        harness.diffCalls[0][0]
      ),
      ""
    );
    assert.equal(
      harness.contentProvider.provideTextDocumentContent(
        harness.diffCalls[0][1]
      ),
      ""
    );
    const review = harness.informationMessages.find(({ message }) =>
      message.startsWith("Review the generated update")
    );
    assert.ok(review);
    assert.deepEqual(review.actions, ["Apply changes", "Discard"]);
    assert.equal(harness.editCalls.length, 1);
    assert.equal(harness.editCalls[0].replacements.length, 1);

    const [{ range }] = harness.editCalls[0].replacements;
    const untouchedStart = originalText.indexOf("# Untouched");
    assert.ok(range.start.offset >= "# Empty\n".length);
    assert.ok(range.end.offset <= untouchedStart);
    assert.notDeepEqual(
      [range.start.offset, range.end.offset],
      [0, originalText.length]
    );
    assert.equal(
      harness.document.getText().slice(
        harness.document.getText().indexOf("# Untouched")
      ),
      originalText.slice(untouchedStart)
    );
    assert.match(
      harness.document.getText(),
      /<!-- codex-note-helper:generated:start id=heading-[a-f0-9]{64}-1 -->\nGenerated paragraph\./u
    );
  });
});

test("apply preserves arbitrary editor layouts and edits only the source note", async (t) => {
  const layouts = [
    { activeColumn: 2, name: "source on the left", sourceColumn: 1 },
    { activeColumn: 1, name: "source on the right", sourceColumn: 2 },
    { activeColumn: 3, name: "source among four groups", sourceColumn: 4 }
  ];

  for (const layout of layouts) {
    await t.test(layout.name, async () => {
      const harness = createWorkflowHarness({
        deferReview: true,
        sourceViewColumn: layout.sourceColumn
      });
      try {
        const originalText = harness.document.getText();
        const other = harness.addDocument(
          "# Other\nunchanged\n",
          path.join(path.parse(process.cwd()).root, "notes", "other.md"),
          "/notes/other.md"
        );
        other.editor.viewColumn = layout.sourceColumn === 1 ? 2 : 1;

        const fillPromise = harness.vscode.commands.executeCommand(
          "codexNoteHelper.fillWithCodex"
        );
        await harness.reviewStarted;

        const reviewEditor = {
          document: { uri: harness.diffCalls[0][1] },
          viewColumn: layout.activeColumn
        };
        const extraEditor = {
          document: {
            uri: createUri({ scheme: "file", path: "/notes/extra.md" })
          },
          viewColumn: 3
        };
        const visibleEditors = [
          other.editor,
          reviewEditor,
          harness.editor,
          extraEditor
        ];
        const visibleColumns = visibleEditors.map(({ viewColumn }) => viewColumn);
        harness.setVisibleEditors(visibleEditors);
        harness.focusEditor(reviewEditor);

        harness.resolveReview();
        await fillPromise;

        assert.equal(harness.showTextDocumentCalls.length, 0);
        assert.equal(harness.workspaceEditCalls.length, 1);
        const operations = harness.workspaceEditCalls[0].operations;
        assert.ok(
          operations.length > 0,
          "the workspace edit must contain validated replacements"
        );
        assert.ok(
          operations.every(
            ({ uri }) => uri.toString() === harness.document.uri.toString()
          ),
          "the workspace edit must target only the source note"
        );
        const untouchedStart = originalText.indexOf("# Untouched");
        assert.ok(
          operations.every(
            ({ range, replacement }) =>
              range.start.offset >= "# Empty\n".length &&
              range.end.offset <= untouchedStart &&
              typeof replacement === "string" &&
              replacement.includes("codex-note-helper:generated:start")
          ),
          "every workspace replacement must stay inside the reviewed target range"
        );
        assert.equal(harness.vscode.window.activeTextEditor, reviewEditor);
        assert.deepEqual(harness.vscode.window.visibleTextEditors, visibleEditors);
        assert.deepEqual(
          harness.vscode.window.visibleTextEditors.map(({ viewColumn }) => viewColumn),
          visibleColumns
        );
        assert.equal(harness.editor.viewColumn, layout.sourceColumn);
        assert.equal(other.document.getText(), "# Other\nunchanged\n");
        assert.notEqual(harness.document.getText(), originalText);
      } finally {
        await harness.dispose();
      }
    });
  }
});

test("review completion closes only the exact extension-owned diff tab", async () => {
  const harness = createWorkflowHarness({ deferReview: true });
  try {
    const fillPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.fillWithCodex"
    );
    await harness.reviewStarted;

    const [originalUri, proposedUri] = harness.diffCalls[0];
    const ownedDiff = {
      input: { original: originalUri, modified: proposedUri }
    };
    const unrelatedDiff = {
      input: {
        original: originalUri,
        modified: createUri({ scheme: "file", path: "/notes/unrelated.md" })
      }
    };
    const markdownPreview = { input: { viewType: "vscode.markdown.preview.editor" } };
    const groups = [
      { tabs: [markdownPreview, ownedDiff] },
      { tabs: [unrelatedDiff] }
    ];
    harness.setTabGroups(groups);

    harness.resolveReview();
    await fillPromise;

    assert.equal(harness.closedTabCalls.length, 1);
    assert.deepEqual(harness.closedTabCalls[0], {
      preserveFocus: true,
      tabs: [ownedDiff]
    });
    assert.deepEqual(groups[0].tabs, [markdownPreview]);
    assert.deepEqual(groups[1].tabs, [unrelatedDiff]);
  } finally {
    await harness.dispose();
  }
});

test("leaveUnsaved is the default and never explicitly saves after apply", async () => {
  await withHarness({}, async (harness) => {
    const originalText = harness.document.getText();

    await harness.vscode.commands.executeCommand("codexNoteHelper.fillWithCodex");

    assert.equal(harness.configValues.applySaveBehavior, "leaveUnsaved");
    assert.equal(harness.workspaceEditCalls.length, 1);
    assert.equal(harness.saveCalls.length, 0);
    assert.equal(harness.document.isDirty, true);
    assert.notEqual(harness.document.getText(), originalText);
  });
});

test("saveIfCleanBeforeApply uses the dirty state immediately before apply", async (t) => {
  const scenarios = [
    {
      dirtyAtGeneration: false,
      dirtyBeforeApply: true,
      expectedSaveCalls: 0,
      name: "became dirty during review"
    },
    {
      dirtyAtGeneration: true,
      dirtyBeforeApply: false,
      expectedSaveCalls: 1,
      name: "became clean during review"
    }
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      const harness = createWorkflowHarness({
        configuration: { applySaveBehavior: "saveIfCleanBeforeApply" },
        deferReview: true,
        documentInitiallyDirty: scenario.dirtyAtGeneration
      });
      try {
        const originalText = harness.document.getText();
        const fillPromise = harness.vscode.commands.executeCommand(
          "codexNoteHelper.fillWithCodex"
        );
        await harness.reviewStarted;
        harness.setDocumentDirty(scenario.dirtyBeforeApply);

        harness.resolveReview();
        await fillPromise;

        assert.equal(harness.workspaceEditCalls.length, 1);
        assert.equal(harness.saveCalls.length, scenario.expectedSaveCalls);
        assert.notEqual(harness.document.getText(), originalText);
        assert.equal(
          harness.document.isDirty,
          scenario.expectedSaveCalls === 0
        );
      } finally {
        await harness.dispose();
      }
    });
  }
});

test("save failures keep the applied content without retrying the edit", async (t) => {
  for (const [name, documentSaveResult] of [
    ["save resolves false", false],
    ["save rejects", new Error("disk unavailable")]
  ]) {
    await t.test(name, async () => {
      await withHarness(
        {
          configuration: { applySaveBehavior: "saveIfCleanBeforeApply" },
          documentSaveResult
        },
        async (harness) => {
          const originalText = harness.document.getText();

          await harness.vscode.commands.executeCommand(
            "codexNoteHelper.fillWithCodex"
          );

          assert.equal(harness.workspaceEditCalls.length, 1);
          assert.equal(harness.editCalls.length, 1);
          assert.equal(harness.saveCalls.length, 1);
          assert.notEqual(harness.document.getText(), originalText);
          assert.equal(harness.document.isDirty, true);
          assert.ok(
            harness.warningMessages.some(
              (message) =>
                message.startsWith("Applied ") &&
                message.includes("Saving failed")
            )
          );
          assert.equal(
            harness.contextKeys.get("codexNoteHelper.hasPendingReview"),
            false
          );
        }
      );
    });
  }
});

test("Apply uses the current save setting when a pending review is decided", async (t) => {
  for (const scenario of [
    {
      after: "leaveUnsaved",
      before: "saveIfCleanBeforeApply",
      expectedSaveCalls: 0,
      expectedDirty: true,
      name: "a changed setting can prevent a save"
    },
    {
      after: "saveIfCleanBeforeApply",
      before: "leaveUnsaved",
      expectedSaveCalls: 1,
      expectedDirty: false,
      name: "a changed setting can opt into a safe save"
    }
  ]) {
    await t.test(scenario.name, async () => {
      const harness = createWorkflowHarness({
        configuration: { applySaveBehavior: scenario.before },
        deferReview: true
      });
      try {
        const fillPromise = harness.vscode.commands.executeCommand(
          "codexNoteHelper.fillWithCodex"
        );
        await harness.reviewStarted;
        harness.changeConfiguration("applySaveBehavior", scenario.after);

        harness.resolveReview();
        await fillPromise;

        assert.equal(harness.saveCalls.length, scenario.expectedSaveCalls);
        assert.equal(harness.document.isDirty, scenario.expectedDirty);
      } finally {
        await harness.dispose();
      }
    });
  }
});

test("post-Apply save outcomes use accurate notification severity", async (t) => {
  const scenarios = [
    {
      expectedFragment: "The note is saved",
      expectedSeverity: "information",
      name: "explicit save",
      options: {}
    },
    {
      expectedFragment: "The note is saved",
      expectedSeverity: "information",
      name: "VS Code already auto-saved",
      options: { autoSaveAfterApply: true }
    },
    {
      expectedFragment: "already contained unsaved changes",
      expectedSeverity: "warning",
      name: "pre-existing dirty content",
      options: { documentInitiallyDirty: true }
    },
    {
      expectedFragment: "Save-time actions changed",
      expectedSeverity: "warning",
      name: "save participant changed content",
      options: {
        afterDocumentSave(document) {
          document.replaceText(`${document.getText()}\n<!-- save participant -->`);
        }
      }
    },
    {
      expectedFragment: "changed after Apply and has unsaved changes",
      expectedSeverity: "warning",
      name: "a concurrent change remains dirty after save",
      options: {
        afterDocumentSave(document) {
          document.replaceText(`${document.getText()}\n<!-- concurrent edit -->`);
        },
        documentDirtyAfterSave: true
      }
    }
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      await withHarness(
        {
          ...scenario.options,
          configuration: { applySaveBehavior: "saveIfCleanBeforeApply" }
        },
        async (harness) => {
          await harness.vscode.commands.executeCommand(
            "codexNoteHelper.fillWithCodex"
          );

          const information = harness.informationMessages
            .map(({ message }) => message)
            .find((message) => message.startsWith("Applied "));
          const warning = harness.warningMessages.find((message) =>
            message.startsWith("Applied ")
          );
          const notification =
            scenario.expectedSeverity === "warning" ? warning : information;
          assert.match(notification, new RegExp(scenario.expectedFragment, "u"));
          assert.equal(
            scenario.expectedSeverity === "warning" ? information : warning,
            undefined
          );
        }
      );
    });
  }
});

test("the completion notification rechecks document state after diff cleanup", async () => {
  const harness = createWorkflowHarness({
    configuration: { applySaveBehavior: "saveIfCleanBeforeApply" },
    deferReview: true,
    duringTabClose(document) {
      document.replaceText(`${document.getText()}\n<!-- changed during cleanup -->`);
    }
  });
  try {
    const fillPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.fillWithCodex"
    );
    await harness.reviewStarted;
    const [originalUri, proposedUri] = harness.diffCalls[0];
    harness.setTabGroups([
      {
        tabs: [{ input: { original: originalUri, modified: proposedUri } }]
      }
    ]);

    harness.resolveReview();
    await fillPromise;

    assert.equal(harness.saveCalls.length, 1);
    assert.equal(harness.document.isDirty, true);
    assert.ok(
      harness.warningMessages.some(
        (message) =>
          message.startsWith("Applied ") &&
          message.includes("changed after Apply and has unsaved changes")
      )
    );
    assert.equal(
      harness.informationMessages.some(({ message }) =>
        message.includes("The note is saved")
      ),
      false
    );
  } finally {
    await harness.dispose();
  }
});

test("closing the source during diff cleanup never reports it as saved", async () => {
  const harness = createWorkflowHarness({
    deferReview: true,
    duringTabClose(document, _workspace, closeSourceDocument) {
      // VS Code clears dirty state when a document is disposed, including when
      // the user closes it and chooses not to save the applied edit.
      document.isDirty = false;
      closeSourceDocument();
    }
  });
  try {
    const fillPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.fillWithCodex"
    );
    await harness.reviewStarted;
    const [originalUri, proposedUri] = harness.diffCalls[0];
    harness.setTabGroups([
      {
        tabs: [{ input: { original: originalUri, modified: proposedUri } }]
      }
    ]);

    harness.resolveReview();
    await fillPromise;

    assert.equal(harness.document.isClosed, true);
    assert.equal(harness.saveCalls.length, 0);
    assert.ok(
      harness.warningMessages.some(
        (message) =>
          message.startsWith("Applied ") &&
          message.includes("whether the reviewed changes were kept could not be verified")
      )
    );
    assert.equal(
      harness.informationMessages.some(({ message }) =>
        message.includes("The note is saved")
      ),
      false
    );
    assert.equal(harness.errorMessages.length, 0);
    assert.equal(harness.failureLogs.length, 0);
  } finally {
    await harness.dispose();
  }
});

test("replacing the source instance during cleanup never reports it as saved", async () => {
  const harness = createWorkflowHarness({
    deferReview: true,
    duringTabClose(document, workspace) {
      document.isDirty = false;
      const replacement = createDocument(
        document.getText(),
        document.uri.fsPath,
        document.uri.path
      );
      workspace.textDocuments = [replacement];
    }
  });
  try {
    const fillPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.fillWithCodex"
    );
    await harness.reviewStarted;
    const [originalUri, proposedUri] = harness.diffCalls[0];
    harness.setTabGroups([
      {
        tabs: [{ input: { original: originalUri, modified: proposedUri } }]
      }
    ]);

    harness.resolveReview();
    await fillPromise;

    assert.equal(harness.document.isClosed, false);
    assert.equal(harness.saveCalls.length, 0);
    assert.ok(
      harness.warningMessages.some(
        (message) =>
          message.startsWith("Applied ") &&
          message.includes("whether the reviewed changes were kept could not be verified")
      )
    );
    assert.equal(
      harness.informationMessages.some(({ message }) =>
        message.includes("The note is saved")
      ),
      false
    );
    assert.equal(harness.errorMessages.length, 0);
    assert.equal(harness.failureLogs.length, 0);
  } finally {
    await harness.dispose();
  }
});

test("a rejected post-Apply warning cannot turn an applied edit into a failure", async () => {
  await withHarness(
    {
      configuration: { applySaveBehavior: "saveIfCleanBeforeApply" },
      documentSaveResult: false,
      failWarningNotification: true
    },
    async (harness) => {
      const originalText = harness.document.getText();

      await harness.vscode.commands.executeCommand(
        "codexNoteHelper.fillWithCodex"
      );
      await new Promise((resolve) => setImmediate(resolve));

      assert.notEqual(harness.document.getText(), originalText);
      assert.equal(harness.workspaceEditCalls.length, 1);
      assert.equal(harness.failureLogs.length, 0);
      assert.ok(
        harness.diagnostics.some((message) =>
          message.includes("confirmation could not be shown")
        )
      );
    }
  );
});

test("CLI source selection requires explicit bundled opt-in and starts no process", async () => {
  await withHarness(
    {
      bundledCandidateAvailable: true,
      openAiExtension: { extensionPath: "C:\\official-openai-extension" },
      quickPickValue: "bundled",
      warningChoice: "Use bundled CLI"
    },
    async (harness) => {
      await harness.vscode.commands.executeCommand(
        "codexNoteHelper.chooseCliSource"
      );

      assert.deepEqual(
        harness.configUpdates.map(({ name, target, value }) => ({
          name,
          target,
          value
        })),
        [
          { name: "codexCommand", target: 1, value: "codex" },
          {
            name: "allowBundledCodexFromOpenAIExtension",
            target: 1,
            value: true
          }
        ]
      );
      assert.equal(
        harness.contextKeys.get("codexNoteHelper.cliSourceConfigured"),
        true
      );
      assert.equal(harness.resolverCalls.length, 0);
      assert.equal(harness.runProcessCalls.length, 0);
    }
  );
});

test("PATH CLI selection is single-flight and disables bundled fallback first", async () => {
  await withHarness(
    {
      configuration: { allowBundledCodexFromOpenAIExtension: true },
      quickPickValue: "path"
    },
    async (harness) => {
      const first = harness.vscode.commands.executeCommand(
        "codexNoteHelper.chooseCliSource"
      );
      const second = harness.vscode.commands.executeCommand(
        "codexNoteHelper.chooseCliSource"
      );
      await Promise.all([first, second]);

      assert.equal(harness.quickPickCalls.length, 1);
      assert.deepEqual(
        harness.configUpdates.map(({ name, value }) => ({ name, value })),
        [
          {
            name: "allowBundledCodexFromOpenAIExtension",
            value: false
          },
          { name: "codexCommand", value: "codex" }
        ]
      );
      assert.equal(
        harness.contextKeys.get("codexNoteHelper.cliSourceConfigured"),
        true
      );
      assert.equal(harness.resolverCalls.length, 0);
      assert.equal(harness.runProcessCalls.length, 0);
    }
  );
});

test("CLI selection verifies the final effective settings before completion", async () => {
  await withHarness(
    {
      afterConfigurationUpdate({ configValues, name }) {
        if (name === "codexCommand") {
          configValues.allowBundledCodexFromOpenAIExtension = true;
        }
      },
      quickPickValue: "path"
    },
    async (harness) => {
      await harness.vscode.commands.executeCommand(
        "codexNoteHelper.chooseCliSource"
      );

      assert.equal(
        harness.contextKeys.get("codexNoteHelper.cliSourceConfigured"),
        false
      );
      assert.ok(
        harness.errorMessages.some(({ message }) =>
          message.includes("setting is invalid")
        )
      );
      assert.equal(
        harness.informationMessages.some(({ message }) =>
          message.includes("CLI on PATH is selected")
        ),
        false
      );
    }
  );
});

test("a valid absolute CLI setting completes the chooser walkthrough step", async () => {
  await withHarness({ quickPickValue: "settings" }, async (harness) => {
    await harness.vscode.commands.executeCommand(
      "codexNoteHelper.chooseCliSource"
    );

    assert.ok(
      harness.executedCommands.some(
        ({ args, id }) =>
          id === "workbench.action.openSettings" &&
          args[0] === "codexNoteHelper.codexCommand"
      )
    );
    assert.notEqual(
      harness.contextKeys.get("codexNoteHelper.cliSourceConfigured"),
      true
    );

    harness.changeConfiguration("codexCommand", "C:\\trusted\\codex.exe");
    assert.equal(
      harness.contextKeys.get("codexNoteHelper.cliSourceConfigured"),
      true
    );
    assert.equal(
      harness.contextKeys.get("codexNoteHelper.initialDiagnosticsPassed"),
      false
    );

    harness.changeConfiguration("codexCommand", "codex --unsafe");
    assert.equal(
      harness.contextKeys.get("codexNoteHelper.cliSourceConfigured"),
      false
    );
  });
});

test("activation restores only an explicitly configured CLI source", async (t) => {
  await t.test("default PATH command remains unselected", async () => {
    await withHarness({}, async (harness) => {
      assert.equal(
        harness.contextKeys.get("codexNoteHelper.cliSourceConfigured"),
        false
      );
    });
  });

  for (const [name, configuration] of [
    ["absolute path", { codexCommand: "C:\\trusted\\codex.exe" }],
    [
      "bundled opt-in",
      { allowBundledCodexFromOpenAIExtension: true }
    ]
  ]) {
    await t.test(name, async () => {
      await withHarness({ configuration }, async (harness) => {
        assert.equal(
          harness.contextKeys.get("codexNoteHelper.cliSourceConfigured"),
          true
        );
      });
    });
  }
});

test("missing CLI offers the bundled setting without enabling it automatically", async () => {
  const resolverError = new Error("private path C:/secret/codex.exe");
  resolverError.code = "EXECUTABLE_NOT_FOUND";
  resolverError.phase = "preflight";
  await withHarness(
    {
      bundledCandidateAvailable: true,
      errorChoice: "Open bundled CLI setting",
      openAiExtension: { extensionPath: "C:\\official-openai-extension" },
      resolverError
    },
    async (harness) => {
      await harness.vscode.commands.executeCommand(
        "codexNoteHelper.fillWithCodex"
      );
      await new Promise((resolve) => setImmediate(resolve));

      assert.equal(harness.runProcessCalls.length, 0);
      assert.equal(harness.configUpdates.length, 0);
      const errorUi = harness.errorMessages.find(({ actions }) =>
        actions.includes("Open bundled CLI setting")
      );
      assert.ok(errorUi);
      assert.ok(
        harness.executedCommands.some(
          ({ args, id }) =>
            id === "workbench.action.openSettings" &&
            args[0] ===
              "codexNoteHelper.allowBundledCodexFromOpenAIExtension"
        )
      );
      assert.equal(harness.failureLogs.length, 1);
      assert.match(
        harness.failureLogs[0].entry,
        /preflight; code: EXECUTABLE_NOT_FOUND/u
      );
      assert.match(
        harness.failureLogs[0].entry,
        /Codex process started: no/u
      );
      assert.equal(harness.failureLogs[0].entry.includes("C:/secret"), false);
    }
  );
});

test("successful diagnostics completes onboarding without generation", async () => {
  await withHarness({}, async (harness) => {
    await harness.vscode.commands.executeCommand(
      "codexNoteHelper.runDiagnostics"
    );

    assert.equal(harness.runProcessCalls.length, 0);
    assert.equal(
      harness.contextKeys.get("codexNoteHelper.initialDiagnosticsPassed"),
      true
    );
    assert.ok(harness.diagnostics.some((line) => line.includes("PASS")));
  });
});

test("diagnostics cannot pass after its CLI settings change", async () => {
  const harness = createWorkflowHarness({ deferExecutableResolution: true });
  try {
    const diagnosticsPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.runDiagnostics"
    );
    await harness.resolverStarted;
    harness.changeConfiguration("codexCommand", "C:\\other\\codex.exe");
    harness.resolveExecutableResolution();
    await diagnosticsPromise;

    assert.equal(
      harness.contextKeys.get("codexNoteHelper.initialDiagnosticsPassed"),
      false
    );
    assert.equal(
      harness.diagnostics.some((line) => line.includes("PASS")),
      false
    );
    assert.ok(harness.diagnostics.some((line) => line.includes("FAIL")));
    assert.ok(
      harness.diagnostics.some((line) =>
        line.includes("code: EXECUTABLE_CHANGED")
      )
    );
  } finally {
    await harness.dispose();
  }
});

test("dismissed review notification stays pending and command recovery reuses the proposal", async () => {
  const harness = createWorkflowHarness({ reviewChoice: "dismiss" });
  try {
    const originalText = harness.document.getText();
    const fillPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.fillWithCodex"
    );
    await harness.reviewStarted;
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(harness.editCalls.length, 0);
    assert.equal(harness.document.getText(), originalText);
    assert.equal(harness.runProcessCalls.length, 1);
    assert.equal(harness.diffCalls.length, 1);
    assert.equal(harness.statusBarItems.length, 1);
    assert.equal(harness.statusBarItems[0].visible, true);
    assert.equal(
      harness.statusBarItems[0].command,
      "codexNoteHelper.reopenPendingReview"
    );
    assert.equal(harness.contextKeys.get("codexNoteHelper.reviewReady"), true);
    assert.equal(
      harness.contextKeys.get("codexNoteHelper.hasPendingReview"),
      true
    );
    assert.equal(
      harness.contextKeys.get("codexNoteHelper.activeEditorHasPendingReview"),
      true
    );
    assert.equal(
      harness.informationMessages.some(({ message }) =>
        message.includes("changes were discarded")
      ),
      false
    );

    const [originalUri, proposedUri] = harness.diffCalls[0];
    assert.notEqual(
      harness.contentProvider.provideTextDocumentContent(originalUri),
      ""
    );
    assert.notEqual(
      harness.contentProvider.provideTextDocumentContent(proposedUri),
      ""
    );

    await harness.vscode.commands.executeCommand(
      "codexNoteHelper.reopenPendingReview"
    );
    assert.equal(harness.diffCalls.length, 2);
    assert.equal(harness.diffCalls[1][0].toString(), originalUri.toString());
    assert.equal(harness.diffCalls[1][1].toString(), proposedUri.toString());
    assert.equal(harness.runProcessCalls.length, 1);

    await harness.vscode.commands.executeCommand(
      "codexNoteHelper.applyPendingReview"
    );
    await fillPromise;

    assert.equal(harness.editCalls.length, 1);
    assert.notEqual(harness.document.getText(), originalText);
    assert.equal(harness.runProcessCalls.length, 1);
    assert.equal(harness.statusBarItems[0].visible, false);
    assert.equal(
      harness.contextKeys.get("codexNoteHelper.hasPendingReview"),
      false
    );
    assert.equal(
      harness.contextKeys.get("codexNoteHelper.activeEditorHasPendingReview"),
      false
    );
    assert.equal(
      harness.contentProvider.provideTextDocumentContent(originalUri),
      ""
    );
    assert.equal(
      harness.contentProvider.provideTextDocumentContent(proposedUri),
      ""
    );
  } finally {
    await harness.dispose();
  }
});

test("a dismissed review can be explicitly discarded without another Codex run", async () => {
  const harness = createWorkflowHarness({ reviewChoice: "dismiss" });
  try {
    const originalText = harness.document.getText();
    const fillPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.fillWithCodex"
    );
    await harness.reviewStarted;

    await harness.vscode.commands.executeCommand(
      "codexNoteHelper.discardPendingReview"
    );
    await fillPromise;

    assert.equal(harness.editCalls.length, 0);
    assert.equal(harness.document.getText(), originalText);
    assert.equal(harness.runProcessCalls.length, 1);
    assert.equal(harness.statusBarItems[0].visible, false);
    assert.ok(
      harness.informationMessages.some(({ message }) =>
        message.includes("changes were discarded")
      )
    );
  } finally {
    await harness.dispose();
  }
});

test("palette apply does not operate on a different active note without selection", async () => {
  const harness = createWorkflowHarness({ reviewChoice: "dismiss" });
  try {
    const originalText = harness.document.getText();
    const fillPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.fillWithCodex"
    );
    await harness.reviewStarted;
    const proposedUri = harness.diffCalls[0][1];
    const unrelated = harness.addDocument(
      "# Other\n",
      path.join(path.parse(process.cwd()).root, "notes", "other.md"),
      "/notes/other.md"
    );
    harness.focusEditor(unrelated.editor);

    await harness.vscode.commands.executeCommand(
      "codexNoteHelper.applyPendingReview"
    );
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(harness.editCalls.length, 0);
    assert.equal(harness.document.getText(), originalText);
    assert.equal(harness.statusBarItems[0].visible, true);
    const reviewPicker = harness.quickPickCalls.at(-1);
    assert.equal(reviewPicker.items.length, 1);
    assert.equal(reviewPicker.items[0].label, "example.md");

    harness.focusEditor({ document: { uri: proposedUri } });
    assert.equal(
      harness.contextKeys.get("codexNoteHelper.activeEditorHasPendingReview"),
      true
    );
    await harness.vscode.commands.executeCommand(
      "codexNoteHelper.applyPendingReview"
    );
    await fillPromise;

    assert.equal(harness.editCalls.length, 1);
    assert.equal(harness.editCalls[0].document, harness.document);
    assert.notEqual(harness.document.getText(), originalText);
    assert.equal(unrelated.document.getText(), "# Other\n");
  } finally {
    await harness.dispose();
  }
});

test("multiple pending reviews stay bound to their own diff resources", async () => {
  const harness = createWorkflowHarness({ reviewChoice: "dismiss" });
  try {
    const firstOriginal = harness.document.getText();
    const firstPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.fillWithCodex"
    );
    await harness.waitForReviewCount(1);

    const second = harness.addDocument();
    const secondOriginal = second.document.getText();
    harness.focusEditor(second.editor);
    const secondPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.fillWithCodex"
    );
    await harness.waitForReviewCount(2);

    assert.equal(harness.diffCalls.length, 2);
    assert.equal(harness.runProcessCalls.length, 2);
    assert.match(harness.statusBarItems[0].text, /Review 2 Codex updates/u);
    const firstProposedUri = harness.diffCalls[0][1];
    const secondProposedUri = harness.diffCalls[1][1];

    await harness.vscode.commands.executeCommand(
      "codexNoteHelper.applyPendingReview",
      firstProposedUri
    );
    await firstPromise;

    assert.notEqual(harness.document.getText(), firstOriginal);
    assert.equal(second.document.getText(), secondOriginal);
    assert.equal(harness.editCalls.length, 1);
    assert.equal(harness.editCalls[0].document, harness.document);
    assert.equal(harness.statusBarItems[0].visible, true);

    await harness.vscode.commands.executeCommand(
      "codexNoteHelper.discardPendingReview",
      secondProposedUri
    );
    await secondPromise;

    assert.equal(second.document.getText(), secondOriginal);
    assert.equal(harness.editCalls.length, 1);
    assert.equal(harness.statusBarItems[0].visible, false);
  } finally {
    await harness.dispose();
  }
});

test("changing or closing a note invalidates and cleans a pending review", async (t) => {
  for (const transition of ["change", "close"]) {
    await t.test(transition, async () => {
      const harness = createWorkflowHarness({ reviewChoice: "dismiss" });
      try {
        const originalText = harness.document.getText();
        const fillPromise = harness.vscode.commands.executeCommand(
          "codexNoteHelper.fillWithCodex"
        );
        await harness.reviewStarted;
        const [originalUri, proposedUri] = harness.diffCalls[0];

        if (transition === "change") {
          harness.changeDocument();
        } else {
          harness.closeDocument();
        }
        await fillPromise;
        await new Promise((resolve) => setImmediate(resolve));

        assert.equal(harness.editCalls.length, 0);
        if (transition === "close") {
          assert.equal(harness.document.getText(), originalText);
        }
        assert.equal(harness.statusBarItems[0].visible, false);
        assert.equal(
          harness.contentProvider.provideTextDocumentContent(originalUri),
          ""
        );
        assert.equal(
          harness.contentProvider.provideTextDocumentContent(proposedUri),
          ""
        );
        assert.ok(
          harness.errorMessages.some(({ message }) =>
            message.includes("note changed during generation")
          )
        );
      } finally {
        await harness.dispose();
      }
    });
  }
});

test("deactivation cancels and cleans a dismissed pending review", async () => {
  const harness = createWorkflowHarness({ reviewChoice: "dismiss" });
  const fillPromise = harness.vscode.commands.executeCommand(
    "codexNoteHelper.fillWithCodex"
  );
  await harness.reviewStarted;
  const [originalUri, proposedUri] = harness.diffCalls[0];

  await settleWithin(harness.dispose());
  await settleWithin(fillPromise);

  assert.equal(harness.editCalls.length, 0);
  assert.equal(harness.statusBarItems[0].visible, false);
  assert.equal(harness.contentProvider.provideTextDocumentContent(originalUri), "");
  assert.equal(harness.contentProvider.provideTextDocumentContent(proposedUri), "");
});

test("an approved executable is fingerprinted again before probe and generation", async () => {
  await withHarness(
    { executableKeys: [EXECUTABLE_KEY, "b".repeat(64)] },
    async (harness) => {
      const originalText = harness.document.getText();
      await harness.vscode.commands.executeCommand(
        "codexNoteHelper.fillWithCodex"
      );

      assert.equal(harness.resolverCalls.length, 2);
      assert.equal(harness.runProcessCalls.length, 0);
      assert.equal(harness.editCalls.length, 0);
      assert.equal(harness.document.getText(), originalText);
      assert.ok(
        harness.errorMessages.some(({ message }) =>
          message.includes("rejected by the safety checks")
        )
      );
    }
  );
});

test("standalone executable protection is recursive except at the user home", async (t) => {
  await t.test("ordinary standalone folder", async () => {
    const noteDirectory = path.join(os.homedir(), "notes-project");
    await withHarness(
      { documentFsPath: path.join(noteDirectory, "note.md") },
      async (harness) => {
        await harness.vscode.commands.executeCommand(
          "codexNoteHelper.fillWithCodex"
        );
        for (const call of harness.resolverCalls) {
          assert.ok(call.workspaceRoots.includes(noteDirectory));
        }
      }
    );
  });

  await t.test("home directory", async () => {
    await withHarness(
      { documentFsPath: path.join(os.homedir(), "note.md") },
      async (harness) => {
        await harness.vscode.commands.executeCommand(
          "codexNoteHelper.fillWithCodex"
        );
        for (const call of harness.resolverCalls) {
          assert.equal(call.workspaceRoots.includes(os.homedir()), false);
          assert.ok(call.protectedDirectories.includes(os.homedir()));
        }
      }
    );
  });
});

test("cancelling through the public command during review applies nothing", async () => {
  await withHarness({ deferReview: true }, async (harness) => {
    const originalText = harness.document.getText();
    const fillPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.fillWithCodex"
    );
    await harness.reviewStarted;
    await harness.vscode.commands.executeCommand("codexNoteHelper.cancelRun");
    harness.resolveReview();
    await fillPromise;

    assert.equal(harness.diffCalls.length, 1);
    const [originalUri, proposedUri] = harness.diffCalls[0];
    assert.equal(harness.editCalls.length, 0);
    assert.equal(harness.document.getText(), originalText);
    assert.equal(harness.statusBarItems[0].visible, false);
    assert.equal(harness.contentProvider.provideTextDocumentContent(originalUri), "");
    assert.equal(harness.contentProvider.provideTextDocumentContent(proposedUri), "");
    assert.ok(
      harness.warningMessages.some((message) => message.includes("cancelled"))
    );
  });
});

test("cancel releases a run blocked in executable resolution", async () => {
  const harness = createWorkflowHarness({ deferExecutableResolution: true });
  try {
    const fillPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.fillWithCodex"
    );
    const resolveOptions = await harness.resolverStarted;
    assert.ok(resolveOptions.signal);

    await harness.vscode.commands.executeCommand("codexNoteHelper.cancelRun");
    await settleWithin(fillPromise);

    assert.equal(resolveOptions.signal.aborted, true);
    assert.equal(harness.runProcessCalls.length, 0);
    assert.equal(harness.editCalls.length, 0);
    assert.ok(
      harness.warningMessages.some((message) => message.includes("cancelled"))
    );

    // A late resolver failure must remain observed after cancellation wins.
    harness.rejectExecutableResolution(new Error("late resolver failure"));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    await harness.dispose();
  }
});

test("editing or closing a note aborts wasted generation as a document change", async (t) => {
  for (const transition of ["change", "close"]) {
    await t.test(transition, async () => {
      const harness = createWorkflowHarness({ deferExecutableResolution: true });
      try {
        const fillPromise = harness.vscode.commands.executeCommand(
          "codexNoteHelper.fillWithCodex"
        );
        const resolveOptions = await harness.resolverStarted;
        if (transition === "change") {
          harness.changeDocument();
        } else {
          harness.closeDocument();
        }
        await settleWithin(fillPromise);
        assert.equal(resolveOptions.signal.aborted, true);
        harness.rejectExecutableResolution(new Error("late resolver failure"));
        await new Promise((resolve) => setImmediate(resolve));
        assert.ok(
          harness.errorMessages.some(({ message }) =>
            message.includes("note changed during generation")
          )
        );
        assert.equal(
          harness.warningMessages.some((message) => message.includes("cancelled")),
          false
        );
      } finally {
        await harness.dispose();
      }
    });
  }
});

test("a non-content document notification does not abort generation", async () => {
  const harness = createWorkflowHarness({ deferExecutableResolution: true });
  try {
    const fillPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.fillWithCodex"
    );
    const resolveOptions = await harness.resolverStarted;

    harness.signalNonContentDocumentChange();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(resolveOptions.signal.aborted, false);

    await harness.vscode.commands.executeCommand("codexNoteHelper.cancelRun");
    await settleWithin(fillPromise);
    harness.rejectExecutableResolution(new Error("late resolver failure"));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    await harness.dispose();
  }
});

test("deactivate releases a run blocked in executable resolution", async () => {
  const harness = createWorkflowHarness({ deferExecutableResolution: true });
  const fillPromise = harness.vscode.commands.executeCommand(
    "codexNoteHelper.fillWithCodex"
  );
  await harness.resolverStarted;

  await settleWithin(harness.dispose());
  await settleWithin(fillPromise);
  harness.rejectExecutableResolution(new Error("late resolver failure"));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(harness.runProcessCalls.length, 0);
  assert.equal(harness.editCalls.length, 0);
});

test("the generation deadline covers executable resolution", async () => {
  const harness = createWorkflowHarness({ deferExecutableResolution: true });
  const originalSetTimeout = global.setTimeout;
  const originalClearTimeout = global.clearTimeout;
  const deadlineTimers = [];
  global.setTimeout = (callback, milliseconds, ...args) => {
    if (milliseconds >= 29_000 && milliseconds <= 30_000) {
      const handle = {
        active: true,
        callback: () => {
          if (handle.active) {
            handle.active = false;
            callback(...args);
          }
        },
        milliseconds,
        unref() {}
      };
      deadlineTimers.push(handle);
      return handle;
    }
    return originalSetTimeout(callback, milliseconds, ...args);
  };
  global.clearTimeout = (handle) => {
    if (handle && deadlineTimers.includes(handle)) {
      handle.active = false;
      return;
    }
    originalClearTimeout(handle);
  };

  try {
    const fillPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.fillWithCodex"
    );
    await harness.resolverStarted;
    const deadlineTimer = deadlineTimers.find((handle) => handle.active);
    assert.ok(deadlineTimer);
    deadlineTimer.callback();
    await settleWithin(fillPromise);

    assert.equal(harness.runProcessCalls.length, 0);
    assert.equal(harness.editCalls.length, 0);
    assert.ok(
      harness.errorMessages.some(({ message }) => message.includes("timed out"))
    );
    harness.rejectExecutableResolution(new Error("late resolver failure"));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    global.setTimeout = originalSetTimeout;
    global.clearTimeout = originalClearTimeout;
    await harness.dispose();
  }
});

test("diagnostics times out while executable resolution is blocked", async () => {
  const harness = createWorkflowHarness({ deferExecutableResolution: true });
  const originalSetTimeout = global.setTimeout;
  const originalClearTimeout = global.clearTimeout;
  const deadlineTimers = [];
  global.setTimeout = (callback, milliseconds, ...args) => {
    if (milliseconds >= 29_000 && milliseconds <= 30_000) {
      const handle = {
        active: true,
        callback: () => {
          if (handle.active) {
            handle.active = false;
            callback(...args);
          }
        },
        unref() {}
      };
      deadlineTimers.push(handle);
      return handle;
    }
    return originalSetTimeout(callback, milliseconds, ...args);
  };
  global.clearTimeout = (handle) => {
    if (handle && deadlineTimers.includes(handle)) {
      handle.active = false;
      return;
    }
    originalClearTimeout(handle);
  };

  try {
    const diagnosticsPromise = harness.vscode.commands.executeCommand(
      "codexNoteHelper.runDiagnostics"
    );
    await harness.resolverStarted;
    const deadlineTimer = deadlineTimers.find((handle) => handle.active);
    assert.ok(deadlineTimer);
    deadlineTimer.callback();
    await settleWithin(diagnosticsPromise);

    assert.ok(harness.diagnostics.some((line) => line.includes("FAIL")));
    assert.ok(
      harness.diagnostics.some((line) => line.includes("timed out"))
    );
    assert.ok(
      harness.errorMessages.some(({ message }) =>
        message.includes("diagnostics failed")
      )
    );
    harness.rejectExecutableResolution(new Error("late resolver failure"));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    global.setTimeout = originalSetTimeout;
    global.clearTimeout = originalClearTimeout;
    await harness.dispose();
  }
});

test("diagnostics is single-flight and deactivation cancels a blocked probe", async () => {
  const harness = createWorkflowHarness({ deferExecutableResolution: true });
  const diagnosticsPromise = harness.vscode.commands.executeCommand(
    "codexNoteHelper.runDiagnostics"
  );
  await harness.resolverStarted;

  await harness.vscode.commands.executeCommand("codexNoteHelper.runDiagnostics");
  assert.equal(harness.resolverCalls.length, 1);
  assert.ok(
    harness.informationMessages.some(({ message }) =>
      message.includes("diagnostics are already running")
    )
  );

  await settleWithin(harness.dispose());
  await settleWithin(diagnosticsPromise);
  harness.rejectExecutableResolution(new Error("late diagnostics resolver failure"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(harness.diagnostics.some((line) => line.includes("CANCELLED")));
});

test("a closed or reopened document cannot be edited after review", async (t) => {
  for (const documentTransition of ["closed", "reopened"]) {
    await t.test(documentTransition, async () => {
      await withHarness({ documentTransition }, async (harness) => {
        const originalText = harness.document.getText();
        await harness.vscode.commands.executeCommand(
          "codexNoteHelper.fillWithCodex"
        );

        assert.equal(harness.editCalls.length, 0);
        assert.equal(harness.document.getText(), originalText);
        assert.ok(
          harness.errorMessages.some(({ message }) =>
            message.includes("note changed during generation")
          )
        );
      });
    });
  }
});

test("discard is explicit and transient apply failures keep the review recoverable", async (t) => {
  await t.test("explicit discard", async () => {
    await withHarness({ reviewChoice: "discard" }, async (harness) => {
      const originalText = harness.document.getText();
      await harness.vscode.commands.executeCommand("codexNoteHelper.fillWithCodex");

      assert.equal(harness.editCalls.length, 0);
      assert.equal(harness.document.getText(), originalText);
      assert.ok(
        harness.informationMessages.some(({ message }) =>
          message.includes("changes were discarded")
        )
      );
    });
  });

  await t.test("workspace.applyEdit resolves false", async () => {
    await withHarness({ workspaceApplyEditResults: [false, true] }, async (harness) => {
      const originalText = harness.document.getText();
      const fillPromise = harness.vscode.commands.executeCommand(
        "codexNoteHelper.fillWithCodex"
      );
      await harness.reviewStarted;
      await waitForCondition(() =>
        harness.errorMessages.some(({ message }) =>
          message.includes("remains pending for review")
        )
      );

      const [originalUri, proposedUri] = harness.diffCalls[0];
      assert.equal(harness.editCalls.length, 1);
      assert.equal(harness.document.getText(), originalText);
      assert.equal(harness.statusBarItems[0].visible, true);
      assert.notEqual(
        harness.contentProvider.provideTextDocumentContent(originalUri),
        ""
      );
      assert.notEqual(
        harness.contentProvider.provideTextDocumentContent(proposedUri),
        ""
      );

      await harness.vscode.commands.executeCommand(
        "codexNoteHelper.applyPendingReview",
        proposedUri
      );
      await fillPromise;

      assert.equal(harness.editCalls.length, 2);
      assert.notEqual(harness.document.getText(), originalText);
      assert.equal(harness.runProcessCalls.length, 1);
      assert.equal(harness.statusBarItems[0].visible, false);
      assert.equal(
        harness.contentProvider.provideTextDocumentContent(originalUri),
        ""
      );
    });
  });

  await t.test("workspace.applyEdit rejects once", async () => {
    await withHarness({ workspaceApplyEditFailures: 1 }, async (harness) => {
      const originalText = harness.document.getText();
      const fillPromise = harness.vscode.commands.executeCommand(
        "codexNoteHelper.fillWithCodex"
      );
      await harness.reviewStarted;
      await waitForCondition(() =>
        harness.errorMessages.some(({ message }) =>
          message.includes("remains pending for review")
        )
      );

      const proposedUri = harness.diffCalls[0][1];
      assert.equal(harness.editCalls.length, 0);
      assert.equal(harness.document.getText(), originalText);
      assert.equal(harness.statusBarItems[0].visible, true);

      await harness.vscode.commands.executeCommand(
        "codexNoteHelper.applyPendingReview",
        proposedUri
      );
      await fillPromise;

      assert.equal(harness.editCalls.length, 1);
      assert.notEqual(harness.document.getText(), originalText);
      assert.equal(harness.runProcessCalls.length, 1);
    });
  });
});

test("forbidden tool events and invalid structured output never reach review or apply", async (t) => {
  const scenarios = [
    {
      expectedMessage: "attempted an operation disabled",
      runResult: "forbidden-tool"
    },
    {
      expectedMessage: "invalid structured response",
      runResult: "invalid-structured-output"
    }
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.runResult, async () => {
      await withHarness({ runResult: scenario.runResult }, async (harness) => {
        const originalText = harness.document.getText();
        await harness.vscode.commands.executeCommand(
          "codexNoteHelper.fillWithCodex"
        );

        assert.equal(harness.diffCalls.length, 0);
        assert.equal(harness.editCalls.length, 0);
        assert.equal(harness.document.getText(), originalText);
        assert.ok(
          harness.errorMessages.some(({ message }) =>
            message.includes(scenario.expectedMessage)
          )
        );
      });
    });
  }
});

test("malformed Markdown is reported as a document problem without misleading settings actions", async () => {
  await withHarness(
    {
      text: [
        "# Broken",
        "<!-- codex-note-helper:generated:start id=not-valid -->",
        "content"
      ].join("\n")
    },
    async (harness) => {
      await harness.vscode.commands.executeCommand(
        "codexNoteHelper.listTargetHeadings"
      );

      assert.equal(harness.resolverCalls.length, 0);
      assert.equal(harness.errorMessages.length, 1);
      assert.match(harness.errorMessages[0].message, /malformed Markdown/u);
      assert.deepEqual(harness.errorMessages[0].actions, ["Open failure log"]);
      assert.match(
        harness.failureLogs[0].entry,
        /extension validation failure \(parse\)/u
      );
    }
  );
});

test("terminal notifications do not retain run locks or block deactivation", async (t) => {
  await t.test("failure action", async () => {
    const harness = createWorkflowHarness({
      deferErrorMessage: true,
      runResult: "invalid-structured-output"
    });
    try {
      await settleWithin(
        harness.vscode.commands.executeCommand("codexNoteHelper.fillWithCodex")
      );
      await settleWithin(
        harness.vscode.commands.executeCommand("codexNoteHelper.fillWithCodex")
      );
      assert.equal(harness.runProcessCalls.length, 2);
      assert.equal(
        harness.warningMessages.some((message) =>
          message.includes("already running")
        ),
        false
      );
      await settleWithin(harness.dispose());
      harness.resolveErrorMessage();
    } finally {
      harness.resolveErrorMessage();
    }
  });

  await t.test("success notification", async () => {
    const harness = createWorkflowHarness({ deferSuccessNotification: true });
    try {
      await settleWithin(
        harness.vscode.commands.executeCommand("codexNoteHelper.fillWithCodex")
      );
      assert.equal(harness.editCalls.length, 1);
      await settleWithin(harness.dispose());
      harness.resolveSuccessMessage();
    } finally {
      harness.resolveSuccessMessage();
    }
  });
});

test("a failed post-apply notification does not report that nothing was applied", async () => {
  await withHarness({ failSuccessNotification: true }, async (harness) => {
    const originalText = harness.document.getText();
    await harness.vscode.commands.executeCommand("codexNoteHelper.fillWithCodex");

    assert.equal(harness.editCalls.length, 1);
    assert.notEqual(harness.document.getText(), originalText);
    assert.equal(harness.errorMessages.length, 0);
    assert.equal(
      [...harness.informationMessages, ...harness.errorMessages].some(({ message }) =>
        message.includes("nothing was applied")
      ),
      false
    );
    assert.ok(
      harness.diagnostics.some((line) =>
        line.includes("confirmation could not be shown")
      )
    );
  });
});

test("the exact reviewed input is sent once, with only the chosen nested heading and optional title context", async () => {
  const text = "# Topic\nprivate parent body\n## Skip\n<!-- PRIVATE -->\n## Keep\n<!-- LOCAL -->\n";
  await withHarness({ text }, async (h) => {
    // Even explicit 'never' must not authorize switching from configured H1 to H2.
    const running = runCommand(h, "generateMissingHeadings");
    const panel = await h.inputOpened;
    assert.equal(h.resolverCalls.length, 0);
    assert.equal(h.runProcessCalls.length, 0);
    assert.deepEqual(panel.webviewOptions.localResourceRoots, []);
    assert.equal(panel.webviewOptions.enableCommandUris, false);
    assert.doesNotMatch(panel.html, /Topic|PRIVATE|Skip|Keep|LOCAL/);
    const initial = panel.views[0];
    assert.match(initial.hint, /H1.*H2/);
    assert.doesNotMatch(initial.prompt, /Topic|private parent body|PRIVATE|LOCAL/);
    await panel.send("toggle", 0);
    await panel.send("parents");
    await panel.send("send", null, initial.revision);
    assert.equal(h.resolverCalls.length, 0);
    const reviewed = panel.views.at(-1);
    await panel.send("send");
    await running;
    assert.ok(panel.disposed);
    assert.equal(h.runProcessCalls.length, 1);
    assert.equal(h.runProcessCalls[0].input, reviewed.prompt);
    assert.deepEqual(generationTargets(h), [
      { targetIndex: 0, title: "Keep", existingMarkdown: "", parentTitles: ["Topic"] }
    ]);
    assert.ok(h.document.getText().startsWith(text));
    assert.equal(h.configUpdates.length, 0);
    assert.equal(h.configValues.headingLevel, 1);
  });
});

test("returning to a level keeps an excluded body out of the actual CLI input", async () => {
  const text = "# Project\n## Skip\nPRIVATE\n## Keep\nok\n## Parent\n### Nested\n";
  const configuration = { confirmBeforeRun: "always", headingLevel: 2, fillPolicy: "appendAlways" };
  await withHarness({ text, configuration, markdown: ["One", "Two"] }, async (h) => {
    const running = runCommand(h, "fillWithCodex");
    const panel = await h.inputOpened;
    await panel.send("toggle", 0);
    await panel.send("parents");
    await panel.send("level", 3);
    await panel.send("level", 2);
    const reviewed = panel.views.at(-1);
    assert.equal(reviewed.includeParents, false);
    assert.doesNotMatch(reviewed.prompt, /Skip|PRIVATE|Nested|parentTitles/);
    assert.equal(h.runProcessCalls.length, 0);
    await panel.send("send");
    await running;
    assert.equal(h.runProcessCalls.length, 1);
    assert.equal(h.runProcessCalls[0].input, reviewed.prompt);
    assert.deepEqual(generationTargets(h).map(row => row.title), ["Keep", "Parent"]);
    assert.ok(h.document.getText().includes("## Skip\nPRIVATE\n"));
    assert.equal(h.editCalls.length, 1);
  });
});

test("selecting a first batch requires explicit Send and does not queue the remaining headings", async () => {
  const text = "# A\n# B\n# C\n# D\n";
  await withHarness({ text, configuration: { maxTargetHeadings: 2 }, markdown: ["One", "Two"] }, async (h) => {
    const running = runCommand(h, "generateMissingHeadings");
    const panel = await h.inputOpened;
    await panel.send("selectFirst");
    const reviewed = panel.views.at(-1);
    assert.deepEqual(reviewed.rows.map(row => row.checked), [true, true, false, false]);
    assert.equal(h.runProcessCalls.length, 0);
    assert.equal(h.resolverCalls.length, 0);
    assert.equal(panel.disposed, false);
    await panel.send("send");
    await running;
    assert.equal(h.runProcessCalls.length, 1);
    assert.equal(h.runProcessCalls[0].input, reviewed.prompt);
    assert.deepEqual(generationTargets(h).map(row => row.title), ["A", "B"]);
    assert.ok(h.document.getText().endsWith("# C\n# D\n"));
    const success = h.informationMessages.at(-1);
    assert.match(success.message, /Save the note when ready/);
    assert.deepEqual(success.actions, []);
  });
});

test("review never starts the CLI after cancellation, close, a source edit or a tab close", async () => {
  for (const stop of ["cancel", "dispose", "changeDocument", "closeDocument"]) {
    const configuration = { confirmBeforeRun: "always" };
    await withHarness({ configuration }, async (h) => {
      const running = runCommand(h, "generateCurrentHeading");
      const panel = await h.inputOpened;
      if (stop === "cancel") await panel.send("cancel");
      else if (stop === "dispose") panel.dispose();
      else h[stop]();
      await panel.send("send");
      await running;
      assert.ok(panel.disposed);
      assert.equal(h.runProcessCalls.length, 0);
      assert.equal(h.resolverCalls.length, 0);
      assert.equal(h.editCalls.length, 0);
    });
  }
});

test("web search, user integrations and excessive selections always get input review", async () => {
  for (const configuration of [
    { enableWebSearch: true }, { ignoreCodexUserConfiguration: false }, { maxTargetHeadings: 1 }
  ]) {
    await withHarness({ text: "# One\n# Two", configuration }, async (h) => {
      const running = runCommand(h, "fillWithCodex");
      const panel = await h.inputOpened;
      const first = panel.views[0];
      if (configuration.enableWebSearch) assert.match(first.subtitle, /Web search On/);
      if (configuration.ignoreCodexUserConfiguration === false) assert.match(first.warning, /integrations/);
      if (configuration.maxTargetHeadings) {
        assert.ok(first.problem);
        await panel.send("send");
        assert.equal(h.runProcessCalls.length, 0);
      }
      await panel.send("toggle", 1);
      await panel.send("send");
      await running;
      assert.deepEqual(generationTargets(h).map((target) => target.title), ["One"]);
    });
  }
});

test("the offline demo protects the original and uses the normal partial Apply with zero CLI calls", async () => {
  await withHarness({
    autoPreview: true, configuration: { applySaveBehavior: "saveIfCleanBeforeApply" },
    reviewChoices: ["Choose headings…", "Apply 1 of 2"], quickPickSelections: [[0]]
  }, async (h) => {
    h.document.getText = () => assert.fail("the demo must not read the existing note");
    await runCommand(h, "startDemo");
    const sample = h.vscode.window.activeTextEditor.document;
    assert.notEqual(sample, h.document);
    assert.equal(sample.uri.scheme, "untitled");
    assert.equal(h.inputPanels.length, 1);
    const view = h.inputPanels[0].views[0];
    assert.equal(view.demo, true);
    assert.equal(view.prompt, undefined);
    assert.equal(view.hasParents, false);
    assert.deepEqual(view.rows.map((row) => row.title), ["KV cache", "Speculative decoding"]);
    assert.equal(h.diffCalls.length, 2);
    assert.equal(h.contextKeys.get("codexNoteHelper.demoReady"), true);
    assert.equal(h.editCalls.length, 1);
    assert.equal(h.editCalls[0].document, sample);
    assert.ok(sample.isDirty);
    const success = h.informationMessages.at(-1);
    assert.match(success.message, /Saving the sample is optional/);
    assert.doesNotMatch(success.message, /Save the note when ready/);
    assert.deepEqual(success.actions, ["Choose CLI source"]);
    assert.equal(h.quickPickCalls.length, 1); // The diff checklist only.
    assert.match(sample.getText(), /My edit/);
    assert.match(sample.getText(), /Reuse keys/);
    assert.doesNotMatch(sample.getText(), /A small model/);
    const draftStates = require("../lib/noteParser").getHeadingStates(sample.getText()).slice(1);
    assert.deepEqual(draftStates.map((item) => [item.hasGenerated, item.locked]), [
      [true, true], [true, false], [false, false]
    ]);
    const lenses = h.lenses(sample);
    assert.ok(lenses.some((lens) => lens.command.title === "Preview sample"));
    await h.click(lenses.find((lens) => lens.command.title === "Unlock draft"));
    assert.doesNotMatch(sample.getText(), / locked -->/);
    assert.equal(h.runProcessCalls.length, 0);
    assert.equal(h.resolverCalls.length, 0);
    assert.equal(h.failureLogs.length, 0);
    assert.equal(h.saveCalls.length, 0);
    assert.equal(h.configUpdates.length, 0);
  });
});

test("the demo offers CLI setup only after Apply and only opens the picker on request", async () => {
  await withHarness({ autoPreview: true, deferSuccessNotification: true }, async (h) => {
    await settleWithin(runCommand(h, "startDemo"));
    const sample = h.vscode.window.activeTextEditor.document;
    const success = h.informationMessages.at(-1);
    assert.match(success.message, /Applied 2 generated sections/);
    assert.deepEqual(success.actions, ["Choose CLI source"]);
    assert.equal(h.quickPickCalls.length, 0);
    h.resolveSuccessMessage(success.actions[0]);
    await waitForCondition(() => h.quickPickCalls.length === 1);
    assert.ok(h.executedCommands.some(call => call.id === "codexNoteHelper.chooseCliSource"));
    assert.ok(sample.isDirty && !sample.isClosed);
    assert.equal(h.configUpdates.length, 0);
    assert.equal(h.runProcessCalls.length, 0);
    assert.equal(h.saveCalls.length, 0);
  });
  await withHarness({ autoPreview: true, reviewChoice: "discard" }, async (h) => {
    await runCommand(h, "startDemo");
    assert.equal(h.informationMessages.some(m => m.actions.includes("Choose CLI source")), false);
    assert.equal(h.quickPickCalls.length, 0);
    assert.equal(h.editCalls.length, 0);
  });
});

test("an unrelated untitled note cannot impersonate a demo", async () => {
  await withHarness({}, async (h) => {
    h.document.uri.scheme = "untitled";
    assert.deepEqual(h.lenses(), []);
    await runCommand(h, "generateMissingHeadings");
    assert.equal(h.inputPanels.length, 0);
    assert.equal(h.resolverCalls.length, 0);
    assert.equal(h.warningMessages.length, 1);
  });
});

test("list targets shows the suggested level without changing configuration or running the CLI", async () => {
  await withHarness({ text: "# Book\n## A\n## B\n" }, async (h) => {
    await runCommand(h, "listTargetHeadings");
    assert.match(h.quickPickCalls[0].options.placeHolder, /H1.*H2/);
    assert.deepEqual(h.quickPickCalls[0].items.map((item) => item.section.title), ["A", "B"]);
    assert.equal(h.configUpdates.length, 0);
    assert.equal(h.runProcessCalls.length, 0);
  });
});

test("a local child reads exactly the reviewed UTF-8 stdin with private notes and unchecked targets removed", async () => {
  const { runProcess } = require("../lib/processRunner");
  const text = [
    "# 論文", "parent body", "## 除外", "unchecked body", "## 手法",
    "- 公開する例 <!-- internal -->", "<!-- private notes", "confidential", "-->", ""
  ].join("\r\n");
  let received;
  await withHarness({
    text,
    configuration: { headingLevel: 2, fillPolicy: "appendAlways", confirmBeforeRun: "always" },
    async onCliRequest({ input, signal }) {
      // Exercise the actual pipe with a local echo process, never a provider.
      const result = await runProcess({
        command: process.execPath,
        args: ["-e", "process.stdin.pipe(process.stdout)"],
        allowEnvKeys: ["PATH", "SYSTEMROOT"],
        input, signal, timeoutMs: 10000
      });
      received = result.stdout;
    }
  }, async (h) => {
    const running = runCommand(h, "fillWithCodex");
    const panel = await h.inputOpened;
    await panel.send("toggle", 0);
    const preview = panel.views.at(-1).prompt;
    await panel.send("send");
    await running;
    assert.equal(received, preview);
    assert.doesNotMatch(received, /論文|parent body|除外|unchecked|internal|private notes|confidential|<!--/);
    assert.deepEqual(JSON.parse(received.split("\n").pop()).targets, [
      { targetIndex: 0, title: "手法", existingMarkdown: "- 公開する例 \r\n" }
    ]);
    assert.ok(h.document.getText().startsWith(text));
    assert.equal(h.editCalls.length, 1);
  });
});
