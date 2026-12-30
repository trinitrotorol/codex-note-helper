"use strict";

const { buildCodexExecPrompt, suggestedHeadingLevel } = require("./noteParser");
const { reviewHtml } = require("./requestView");

// Only the extension owns the snapshot, selection and exact stdin. No Markdown,
// prompt, command or configuration is ever accepted from the webview.
function prepareRequest(targets, options, demo = false) {
  if (!targets.length) return { problem: "empty" };
  if (targets.length > options.maxTargetHeadings) return { problem: "count" };
  if (demo) return { targets, options };
  // A long parent title could otherwise be expanded hundreds of times.
  if (options.includeParentTitles) {
    const length = targets.reduce((sum, section) =>
      sum + section.parentTitles.reduce((n, title) => n + title.length, 0), 0);
    if (length > options.maxInputCharacters) return { problem: "size" };
  }
  const prompt = buildCodexExecPrompt(targets, options);
  return prompt.length > options.maxInputCharacters
    ? { problem: "size" }
    : { targets, options, prompt };
}

const PAGE_SIZE = 25;

function createRequestReview({ groups, options, demo, t, documentLabel, mode, policy }) {
  // Row indexes are stable within this review's immutable document snapshot.
  const savedLevels = new Map();
  let level = suggestedHeadingLevel(groups, options.headingLevel);
  let selected = new Set(groups.get(level).keys());
  let includeParents = false;
  let page = 0;
  let revision = 0;
  let request;
  const levels = [...groups].sort(([a], [b]) => a - b)
    .map(([value, rows]) => ({ value, label: t("H{0} ({1})", value, rows.length) }));

  function snapshot() {
    const rows = groups.get(level);
    const targets = rows.filter((_, index) => selected.has(index));
    const hasParents = !demo && rows.some((section) => section.parentTitles.length);
    request = prepareRequest(targets, {
      ...options, headingLevel: level, includeParentTitles: hasParents && includeParents
    }, demo);
    const problems = {
      empty: t("Select at least one heading."),
      count: t("Select up to {0} headings for one request.", options.maxTargetHeadings),
      size: t("The input exceeds {0} characters. Select fewer headings or reduce the context.", options.maxInputCharacters)
    };
    const start = page * PAGE_SIZE;
    return {
      revision: ++revision,
      documentLabel,
      demo,
      heading: demo ? t("Try a local preview") : t("Review before sending"),
      subtitle: demo
        ? t("Preview the selected sample drafts, then choose which to apply. Locked drafts stay unchanged. No CLI or network is used.")
        : t("{0} · {1} · Web search {2}", mode, policy, options.enableWebSearch ? t("On") : t("Blocked")),
      warning: !demo && !options.ignoreCodexUserConfiguration
        ? t("Codex user configuration is enabled. Configured integrations may run.") : "",
      hint: !groups.has(options.headingLevel)
        ? t("No H{0} headings match. Use H{1} for this run only.", options.headingLevel, level) : "",
      levels,
      level,
      hasParents,
      includeParents,
      count: t("{0} of {1} selected", targets.length, rows.length),
      rows: rows.slice(start, start + PAGE_SIZE).map((section, offset) => ({
        index: start + offset,
        checked: selected.has(start + offset),
        title: section.title || t("Untitled heading"),
        location: t("line {0}", section.lineNumber),
        body: section.promptMarkdown,
        parents: request.options?.includeParentTitles && selected.has(start + offset)
          ? section.parentTitles.join(" › ") : ""
      })),
      previous: page > 0,
      next: start + PAGE_SIZE < rows.length,
      range: t("{0}–{1} of {2}", start + 1, Math.min(rows.length, start + PAGE_SIZE), rows.length),
      prompt: request.prompt,
      problem: problems[request.problem] || "",
      action: demo ? t("Preview locally") : t("Send to Codex CLI"),
      labels: {
        level: t("Heading level"),
        parents: t("Include parent titles for this run"),
        selectFirst: rows.length > options.maxTargetHeadings
          ? t("Select only the first {0}", options.maxTargetHeadings) : "",
        select: t("Select all"),
        clear: t("Clear"),
        empty: t("Title only"),
        previous: t("Previous"),
        next: t("Next"),
        prompt: t("Exact CLI input, including preferences"),
        cancel: t("Cancel")
      }
    };
  }

  function receive(message) {
    if (!message || typeof message !== "object") return;
    if (message.type === "cancel") return { done: true };
    if (message.type === "ready") return { view: snapshot() };
    if (!request || message.revision !== revision) return;
    const rows = groups.get(level);
    switch (message.type) {
      case "level": {
        if (!groups.has(message.value) || level === message.value) return;
        savedLevels.set(level, { selected, page });
        level = message.value;
        const saved = savedLevels.get(level);
        selected = saved?.selected ?? new Set(groups.get(level).keys());
        page = saved?.page ?? 0;
        includeParents = false;
        break;
      }
      case "toggle":
        if (!Number.isInteger(message.value) || message.value < page * PAGE_SIZE ||
            message.value >= Math.min(rows.length, (page + 1) * PAGE_SIZE)) return;
        if (!selected.delete(message.value)) selected.add(message.value);
        break;
      case "select":
        selected = new Set(rows.keys());
        break;
      case "selectFirst":
        if (rows.length <= options.maxTargetHeadings) return;
        selected = new Set(rows.slice(0, options.maxTargetHeadings).keys());
        page = 0;
        break;
      case "clear":
        selected.clear();
        break;
      case "parents":
        if (demo || !rows.some((section) => section.parentTitles.length)) return;
        includeParents = !includeParents;
        break;
      case "previous":
        if (page === 0) return;
        page -= 1;
        break;
      case "next":
        if ((page + 1) * PAGE_SIZE >= rows.length) return;
        page += 1;
        break;
      case "send":
        if (request.problem) return;
        return { done: true, request };
      default:
        return;
    }
    return { view: snapshot() };
  }

  return { receive };
}

function reviewRequest(vscode, input, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  const review = createRequestReview(input);
  const panel = vscode.window.createWebviewPanel(
    "codexNoteHelper.request",
    input.demo ? input.t("Offline demo") : input.t("Review Codex input"),
    vscode.ViewColumn.Beside,
    { enableScripts: true, enableCommandUris: false, localResourceRoots: [] }
  );
  return new Promise((resolve, reject) => {
    let settled = false;
    const subscriptions = [];
    const abort = () => finish(undefined, signal.reason);
    function finish(result, error, closed = false) {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      for (const subscription of subscriptions) subscription.dispose();
      if (!closed) panel.dispose();
      if (error) reject(error);
      else resolve(result);
    }
    signal.addEventListener("abort", abort, { once: true });
    try {
      subscriptions.push(panel.onDidDispose(() => finish(undefined, undefined, true)));
      subscriptions.push(panel.webview.onDidReceiveMessage(async (message) => {
        if (settled) return;
        try {
          const result = review.receive(message);
          if (result?.done) finish(result.request);
          else if (result?.view) await panel.webview.postMessage(result.view);
        } catch (error) {
          finish(undefined, error);
        }
      }));
      panel.webview.html = reviewHtml(vscode.env.language);
    } catch (error) {
      finish(undefined, error);
    }
  });
}

module.exports = { createRequestReview, prepareRequest, reviewRequest };
