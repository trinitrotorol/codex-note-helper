"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  applyGeneratedSectionUpdates, buildCodexExecPrompt, getHeadingStates,
  groupTargetHeadings, suggestedHeadingLevel, toggleHeadingLock
} = require("../lib/noteParser");
const { createRequestReview } = require("../lib/requestReview");
const { reviewHtml } = require("../lib/requestView");
const { validateOptions } = require("../lib/settings");

function data(prompt) {
  return JSON.parse(prompt.split("\nInput data:\n")[1]);
}

function prepare(text, config = {}) {
  const options = validateOptions(config);
  const groups = groupTargetHeadings(text, options.fillPolicy);
  const t = (message, ...args) => message.replace(/\{(\d+)\}/g, (_, i) => args[i]);
  const review = createRequestReview({ groups, options, t, mode: "Research", policy: "Empty", documentLabel: "Note" });
  let revision;
  return function send(type, value, extra) {
    const response = review.receive({ type, revision, value, ...extra });
    if (response?.view) revision = response.view.revision;
    return response;
  };
}

test("an apparently empty section never sends hidden notes and keeps them on Apply", () => {
  for (const newline of ["\n", "\r\n", "\r"]) {
    const text = ["# 次回の議題 <!-- SECRET -->", "<!-- internal", "    SECRET", "-->", ""].join(newline);
    const [section] = getHeadingStates(text);
    assert.ok(section.eligible);
    assert.equal(section.promptMarkdown, "");
    assert.deepEqual(data(buildCodexExecPrompt([section])).targets, [
      { targetIndex: 0, title: "次回の議題", existingMarkdown: "" }
    ]);
    const applied = applyGeneratedSectionUpdates(text, [section], [{ id: section.id, content: "draft" }]);
    assert.ok(applied.text.startsWith(text));
    assert.equal(getHeadingStates(applied.text)[0].promptMarkdown, newline + "draft" + newline);
  }
});

test("inline, multiline and HTML block comments stay local while literal code survives", () => {
  const source = [
    "# Body <!-- SECRET", "SECRET -->intro", "a<!-- SECRET -->b<!-- SECRET -->c",
    "open <!-- SECRET", "    SECRET", " -->end",
    "<div>", "`<!-- SECRET -->`", "<!-- SECRET -->", "</div>", "",
    "`<!-- inline example -->`", "``a ` <!-- inner -->``",
    "~~~md", "<!-- fenced example -->", "~~~", "",
    "    <!-- indented example -->", "", "## Child", "SECRET"
  ].join("\r\n");
  const [section] = getHeadingStates(source, "appendAlways");
  const [{ existingMarkdown, title }] = data(buildCodexExecPrompt([section])).targets;
  assert.equal(title, "Body");
  assert.doesNotMatch(existingMarkdown, /SECRET|Child/);
  assert.match(existingMarkdown, /intro\r\nabc\r\nopen \r\nend/);
  for (const literal of ["inline example", "inner", "fenced example", "indented example"]) {
    assert.ok(existingMarkdown.includes(`<!-- ${literal} -->`));
  }
});

test("an unlocked existing draft uses just its visible text and remains replaceable", () => {
  const source = "# Notes\n<!-- SECRET -->\n";
  const [first] = getHeadingStates(source);
  const { text } = applyGeneratedSectionUpdates(source, [first], [{ id: first.id, content: "old" }]);
  const edited = text.replace("old", "old <!-- SECRET -->draft");
  const [section] = getHeadingStates(edited);
  assert.equal(section.promptMarkdown, "\nold draft\n");
  assert.equal(section.hasGenerated, true);
  assert.doesNotMatch(JSON.stringify(data(buildCodexExecPrompt([section]))), /SECRET|generated:|heading-/);
  const next = applyGeneratedSectionUpdates(edited, [section], [{ id: first.id, content: "new" }]);
  assert.ok(next.text.startsWith(source));
  assert.ok(next.text.includes("new\n<!-- SECRET -->\n"));
  const [locked] = getHeadingStates(toggleHeadingLock(edited, 0).text, "appendAlways");
  assert.throws(() => buildCodexExecPrompt([locked]), /parsed section/);
});

test("level suggestion prefers configuration, then largest group, then shallower level", () => {
  const groups = groupTargetHeadings("# Title\n## Area\n### A\n### B\n## C\n#### D\n## E\n");
  assert.deepEqual([...groups.keys()], [3, 4, 2]);
  assert.equal(suggestedHeadingLevel(groups, 1), 3);
  assert.equal(suggestedHeadingLevel(groups, 4), 4);
  assert.equal(suggestedHeadingLevel(groups, 2), 2);
  assert.equal(suggestedHeadingLevel(groupTargetHeadings("## A\n### B\n## C\n"), 1), 2);
  assert.equal(suggestedHeadingLevel(groupTargetHeadings("# Title\ntext"), 1), undefined);
});

test("only requested ancestor titles leave the note, including Setext and skipped levels", () => {
  const text = [
    "---", "internal: SECRET", "---", "Book <!-- SECRET -->", "====", "SECRET",
    "", "Part", "----", "SECRET", "#### Example", "##### Descendant", "SECRET",
    "# Other", "#### Example", ""
  ].join("\n");
  const sections = groupTargetHeadings(text, "appendAlways").get(4);
  const original = buildCodexExecPrompt(sections);
  assert.doesNotMatch(original, /parentTitles|Book|Part|SECRET|Other|Descendant/);
  const withParents = buildCodexExecPrompt(sections, { includeParentTitles: true });
  assert.doesNotMatch(withParents, /SECRET|Descendant/);
  assert.deepEqual(data(withParents).targets.map((target) => target.parentTitles), [["Book", "Part"], ["Other"]]);
  assert.equal(buildCodexExecPrompt(sections), original);
});

test("review binds Send to the latest host selection and resets context on level changes", () => {
  const send = prepare("# Project\n## Topic\n### A\n### B\n## C\n");
  assert.equal(send("send"), undefined);
  const first = send("ready").view;
  assert.equal(first.level, 3);
  assert.match(first.hint, /H1.*H3/);
  assert.equal(first.includeParents, false);
  assert.equal(send("level", 1), undefined);
  assert.equal(send("toggle", -1), undefined);
  assert.equal(send("toggle", 0.5), undefined);
  assert.equal(send("send", null, { revision: String(first.revision) }), undefined);
  const context = send("parents").view;
  assert.equal(context.rows[0].parents, "Project › Topic");
  const checked = send("toggle", 0).view;
  assert.deepEqual(data(checked.prompt).targets, [
    { title: "B", targetIndex: 0, existingMarkdown: "", parentTitles: ["Project", "Topic"] }
  ]);
  assert.equal(send("send", null, { revision: first.revision }), undefined);
  const changed = send("level", 2).view;
  assert.equal(changed.includeParents, false);
  assert.equal(changed.rows.length, 1);
  const { request } = send("send", null, { targets: [], prompt: "injected", includeParentTitles: true });
  assert.equal(request.prompt, changed.prompt);
  assert.equal(request.options.headingLevel, 2);
  assert.deepEqual(request.targets.map((s) => s.title), ["C"]);
  assert.doesNotMatch(request.prompt, /parentTitles|Project|injected/);
});

test("review remembers exclusions by level and row, including an empty selection, only until closed", () => {
  const source = "# Book\n## Same\nPRIVATE\n## Same\nKeep this\n## Group\n### Detail\n";
  const open = () => prepare(source, { headingLevel: 2, fillPolicy: "appendAlways" });
  const send = open();
  const initial = send("ready").view;
  assert.equal(initial.level, 2);
  assert.equal(initial.labels.selectFirst, "");
  assert.equal(send("selectFirst"), undefined);
  const kept = send("toggle", 0).view;
  assert.doesNotMatch(kept.prompt, /PRIVATE/);
  assert.ok(send("parents").view.includeParents);
  assert.equal(send("level", 3).view.includeParents, false);
  assert.ok(send("clear").view.problem);
  const restored = send("level", 2).view;
  assert.deepEqual(restored.rows.map(row => row.checked), [false, true, true]);
  assert.equal(restored.includeParents, false);
  assert.equal(restored.prompt, kept.prompt);
  assert.match(restored.prompt, /Keep this/);
  assert.equal(send("level", 3).view.rows[0].checked, false);
  assert.equal(send("send"), undefined);
  send("level", 2);
  assert.equal(send("send").request.prompt, kept.prompt);
  assert.equal(open()("ready").view.prompt, initial.prompt);
});

test("selecting the first batch uses the host limit in document order and preserves later edits across pages", () => {
  const source = "# Book\n" + Array.from({ length: 52 }, (_, i) => "## Row " + (i + 1) + "\n").join("") +
    "## Group\n### Detail\n";
  for (const limit of [1, 7, 25, 30]) {
    const send = prepare(source, { maxTargetHeadings: limit });
    const first = send("ready").view;
    assert.equal(first.labels.selectFirst, "Select only the first " + limit);
    assert.ok(first.problem);
    assert.equal(send("send"), undefined);
    send("next");
    assert.equal(send("selectFirst", null, { revision: first.revision }), undefined);
    const limited = send("selectFirst", 200).view;
    assert.equal(limited.previous, false);
    assert.equal(limited.problem, "");
    assert.equal(send("send", null, { revision: first.revision }), undefined);
    assert.deepEqual(data(limited.prompt).targets.map(row => row.title),
      Array.from({ length: limit }, (_, i) => "Row " + (i + 1)));
    const page = send("next").view;
    assert.equal(page.rows.filter(row => row.checked).length, Math.max(0, limit - 25));
    send("toggle", 25);
    const other = send("level", 3).view;
    assert.equal(other.labels.selectFirst, "");
    const returned = send("level", 2).view;
    assert.equal(returned.rows[0].index, 25);
    assert.equal(returned.rows[0].checked, limit <= 25);
    assert.equal(send("clear").view.prompt, undefined);
    assert.equal(send("selectFirst").view.prompt, limited.prompt);
    assert.equal(send("send").request.prompt, limited.prompt);
  }
});

test("a first batch is never sent automatically or allowed to exceed the input size limit", () => {
  const send = prepare("# " + "x".repeat(3000) + "\n# Other\n",
    { maxTargetHeadings: 1, maxInputCharacters: 2500 });
  send("ready");
  assert.match(send("selectFirst").view.problem, /2500/);
  assert.equal(send("send"), undefined);
  assert.equal(send("cancel").done, true);
});

test("review blocks invalid counts and oversized prompts and supports paging without silent truncation", () => {
  const send = prepare("# Same\n".repeat(26));
  const page = send("ready").view;
  assert.ok(page.next && !page.previous);
  assert.match(page.problem, /25/);
  assert.equal(send("send"), undefined);
  assert.equal(send("toggle", 25), undefined);
  assert.ok(send("clear").view.problem);
  assert.equal(send("send"), undefined);
  assert.ok(send("select").view.problem);
  assert.equal(send("next").view.rows.length, 1);
  assert.equal(send("toggle", 25).view.problem, "");
  assert.equal(send("previous").view.rows.length, 25);
  assert.equal(send("send").request.targets.length, 25);
  const large = prepare("# " + "x".repeat(1500) + "\n## A\n## B\n", { maxInputCharacters: 2500 });
  assert.ok(large("ready").view.prompt);
  assert.match(large("parents").view.problem, /2500/);
  assert.equal(large("send"), undefined);
  assert.ok(large("parents").view.prompt);
  assert.ok(large("cancel").done);
});

test("the review webview uses nonce-based CSP and plain text for all note content", () => {
  const html = reviewHtml('ja"><script>unsafe()</script>');
  const nonce = /script-src 'nonce-([a-f0-9]+)'/.exec(html)[1];
  assert.ok(html.includes(`<script nonce="${nonce}">`));
  assert.ok(html.includes(`<style nonce="${nonce}">`));
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /unsafe\(\)|innerHTML|insertAdjacentHTML|eval\(|https?:\/\/|localStorage|setState\(/);
  assert.ok(!reviewHtml("ja").includes(nonce));
  assert.match(reviewHtml("ja"), /<html lang="ja">/);
  assert.equal(validateOptions().confirmBeforeRun, "always");
});

test("regeneration keeps private annotations verbatim inside the block and never duplicates them", () => {
  const input = "# Notes\r\n";
  const [initial] = getHeadingStates(input);
  const id = initial.id;
  const draft = applyGeneratedSectionUpdates(input, [initial], [{ id, content: "draft" }]);
  const privateText = "<!-- TODO\r\n  SECRET\r\n-->\r\n<!-- NEXT -->";
  let text = draft.text.replace("draft", "draft " + privateText);
  for (const content of ["one", "two"]) {
    const [section] = getHeadingStates(text);
    assert.doesNotMatch(section.promptMarkdown, /TODO|SECRET|NEXT/);
    text = applyGeneratedSectionUpdates(text, [section], [{ id, content }]).text;
    assert.equal(text.split(privateText).length, 2);
    assert.ok(text.includes(content + "\r\n" + privateText + "\r\n<!-- codex-note-helper:generated:end"));
  }
});

test("comments cannot expose headings across a raw HTML boundary or a second opening delimiter", () => {
  for (const start of ["<div>\n<!--", "<!-- first --> <!--", "prefix <!--", "prefix \\`<!--"]) {
    const text = ["# Root", start, "", "## SECRET", "  SECRET", "-->", "", "## Public", ""].join("\n");
    const sections = getHeadingStates(text, "appendAlways");
    assert.deepEqual(sections.map((section) => section.title), ["Root", "Public"]);
    for (const section of sections) {
      assert.doesNotMatch(buildCodexExecPrompt([section], { includeParentTitles: true }), /SECRET/);
    }
  }
});

test("inline code needs a matching, unescaped opening delimiter", () => {
  const text = ["# Topic", "\\`<!-- SECRET -->`", "`<!-- SECRET -->``", "` <!-- example --> `"].join("\n");
  const prompt = buildCodexExecPrompt(getHeadingStates(text, "appendAlways"));
  assert.doesNotMatch(prompt, /SECRET/);
  assert.match(prompt, /<!-- example -->/);
});

test("indented paragraph and list annotations are private while indented code after a break is literal", () => {
  for (const lead of ["- source", "1. source", "paragraph", "- source\n"]) {
    const text = "# Header\n" + lead + "\n    <!--SECRET-->\n    <!--\n    SECRET\n    -->\n";
    const [section] = getHeadingStates(text, "appendAlways");
    assert.doesNotMatch(buildCodexExecPrompt([section]), /SECRET/);
    if (lead.includes("source")) assert.equal(section.isBulletsOnly, true);
  }
  for (const source of ["paragraph\n\n    ", "- source\n\n      "]) {
    const [section] = getHeadingStates("# H\n" + source + "<!-- literal -->", "appendAlways");
    assert.match(section.promptMarkdown, /<!-- literal -->/);
  }
});

test("internal title annotations cannot pad the child or ancestor titles in the prompt", () => {
  const text = "Paper<!-- SECRET --> A\n===\n## A<!-- HIDDEN --> topic\n";
  const [, target] = getHeadingStates(text);
  assert.equal(target.title, "A topic");
  assert.deepEqual(target.parentTitles, ["Paper A"]);
});

test("quoted code examples keep their literal markers, without exposing a subsequent private comment", () => {
  const text = [
    "# Topic", "> ~~~html", "> <!-- example -->", "> ~~~",
    "> > ```md", "> > <!-- example 2 -->", "> > ```",
    "> <!-- SECRET -->", "", "<!-- SECRET -->"
  ].join("\n");
  const [section] = getHeadingStates(text, "appendAlways");
  assert.match(section.promptMarkdown, /<!-- example -->/);
  assert.match(section.promptMarkdown, /<!-- example 2 -->/);
  assert.doesNotMatch(section.promptMarkdown, /SECRET/);
});
