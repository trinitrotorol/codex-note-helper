"use strict";

const { randomBytes } = require("node:crypto");

// Runs in VS Code's isolated webview. Even the document label is plain text.
// Keep all note data out of the HTML, script source, URLs and persisted state.
function reviewClient() {
  const host = acquireVsCodeApi();
  const get = (id) => document.getElementById(id);
  const put = (id, value) => { get(id).textContent = value; };
  const element = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  let revision = 0;
  let busy = false;
  let focusId;
  function send(type, value) {
    if (type === "cancel") return host.postMessage({ type });
    if (busy) return;
    busy = true;
    focusId = document.activeElement?.id;
    get("review").inert = true;
    get("send").disabled = true;
    host.postMessage({ type, revision, value });
  }
  for (const name of ["send", "cancel", "selectFirst", "select", "clear", "previous", "next"]) {
    get(name).onclick = () => send(name);
  }
  get("level").onchange = (event) => send("level", Number(event.target.value));
  get("parents").onchange = () => send("parents");
  get("exact").addEventListener("toggle", (event) => {
    if (event.target.open) event.target.scrollIntoView({ block: "start" });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") send("cancel");
  });

  window.addEventListener("message", ({ data }) => {
    if (!data || !Number.isInteger(data.revision) || data.revision <= revision) return;
    revision = data.revision;
    busy = false;
    get("review").inert = false;
    get("review").hidden = false;
    for (const name of ["documentLabel", "heading", "subtitle", "warning", "hint", "count", "range", "problem"]) {
      put(name, data[name]);
    }
    for (const name of ["selectFirst", "select", "clear", "previous", "next", "cancel"]) put(name, data.labels[name]);
    get("selectFirst").hidden = !data.labels.selectFirst;
    put("levelLabel", data.labels.level);
    get("level").replaceChildren(...data.levels.map(({ label, value }) => {
      const option = element("option", label);
      option.value = value;
      option.selected = value === data.level;
      return option;
    }));
    get("level").disabled = data.levels.length === 1;
    get("parentsRow").hidden = !data.hasParents;
    get("parents").checked = data.includeParents;
    put("parentsLabel", data.labels.parents);
    get("targets").replaceChildren(...data.rows.map((row) => {
      const item = element("div");
      const box = element("input");
      box.type = "checkbox";
      box.id = "target-" + row.index;
      box.checked = row.checked;
      box.onchange = () => send("toggle", row.index);
      const content = element("div");
      const label = element("label");
      label.id = "title-" + row.index;
      label.htmlFor = box.id;
      box.setAttribute("aria-labelledby", label.id);
      if (row.parents) label.append(element("small", row.parents));
      label.append(element("strong", row.title));
      content.append(label);
      if (row.body.trim()) content.append(element("pre", row.body));
      else content.append(element("small", data.labels.empty));
      const location = element("small", row.location);
      location.id = "location-" + row.index;
      box.setAttribute("aria-describedby", location.id);
      item.append(box, content, location);
      return item;
    }));
    get("pages").hidden = !data.previous && !data.next;
    get("previous").disabled = !data.previous;
    get("next").disabled = !data.next;
    get("exact").hidden = !data.prompt;
    put("promptLabel", data.labels.prompt);
    put("prompt", data.prompt || "");
    put("send", data.action);
    get("send").disabled = Boolean(data.problem);
    if (focusId) {
      const node = get(focusId);
      (node && !node.disabled ? node : get("heading")).focus({ preventScroll: true });
    }
  });
  host.postMessage({ type: "ready" });
}

function reviewHtml(language) {
  const nonce = randomBytes(24).toString("hex");
  const lang = /^[a-z0-9-]+$/i.test(language || "") ? language : "en";
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style nonce="${nonce}">
    * { box-sizing: border-box }
    [hidden], p:empty { display: none !important }
    body { margin: 0; padding: 0; color: var(--vscode-foreground); background: var(--vscode-editor-background); line-height: 1.5 }
    main { max-width: 54rem; padding: 1.4rem clamp(14px, 4vw, 36px) 0; margin: auto; overflow-wrap: anywhere }
    h1 { margin: .2rem 0; font-weight: 600; font-size: 1.5em }
    p { margin: 0 0 .9rem }
    small { display: block; font-size: .93em; color: var(--vscode-descriptionForeground) }
    #warning, #problem { color: var(--vscode-editorWarning-foreground, var(--vscode-foreground)) }
    #hint { padding-left: .7rem; border-left: 2px solid var(--vscode-focusBorder) }
    .row { display: flex; align-items: center; gap: .55rem; flex-wrap: wrap }
    button, select { border: 1px solid var(--vscode-contrastBorder, transparent); font: inherit; border-radius: 3px; padding: .3rem .85rem; cursor: pointer }
    button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground) }
    button:hover { background: var(--vscode-button-secondaryHoverBackground) }
    #send { color: var(--vscode-button-foreground); background: var(--vscode-button-background) }
    #send:hover { background: var(--vscode-button-hoverBackground) }
    button:disabled { opacity: .55; cursor: default }
    select { background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); border-color: var(--vscode-dropdown-border) }
    select:disabled { cursor: default; opacity: 1 }
    input { margin: 0; accent-color: var(--vscode-focusBorder) }
    :focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: 2px }
    #parentsRow { margin: .6rem 0 }
    #toolbar { margin: 1rem 0 .45rem; gap: .35rem }
    #count { font-weight: 600; margin-right: auto }
    #toolbar button { padding: .22rem .52rem; min-height: 24px }
    #selectFirst { border-color: var(--vscode-contrastBorder, var(--vscode-descriptionForeground)) }
    #targets { border-top: 1px solid var(--vscode-panel-border) }
    #targets > div { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: .75rem; padding: .7rem .3rem; border-bottom: 1px solid var(--vscode-panel-border); align-items: start }
    #targets input { margin-top: .25em }
    #targets label { display: block }
    #targets > div:hover { background: var(--vscode-list-hoverBackground) }
    pre { margin: .35rem 0 0; white-space: pre-wrap; unicode-bidi: plaintext; font: .94em/1.5 var(--vscode-editor-font-family, monospace); user-select: text }
    #pages { margin-top: .6rem; justify-content: space-between }
    details { margin: 1rem 0; min-width: 0; scroll-margin-top: 1rem }
    summary, label, input { cursor: pointer }
    #prompt { padding: .75rem; background: var(--vscode-textCodeBlock-background) }
    footer { position: sticky; bottom: 0; background: var(--vscode-editor-background); padding: .9rem 0; border-top: 1px solid var(--vscode-panel-border); margin-top: 1rem }
    html { scroll-padding-bottom: 6rem }
    @media(max-height: 340px) { footer { position: static } }
  </style>
</head>
<body>
  <main hidden id="review">
    <small id="documentLabel"></small>
    <h1 id="heading" tabindex="-1"></h1>
    <p id="subtitle"></p>
    <p id="warning"></p>
    <p id="hint"></p>
    <div class="row"><label id="levelLabel" for="level"></label><select id="level"></select></div>
    <label id="parentsRow" class="row"><input type="checkbox" id="parents"><span id="parentsLabel"></span></label>
    <div id="toolbar" class="row">
      <span id="count" role="status"></span>
      <button id="selectFirst" aria-controls="targets" hidden></button>
      <button id="select"></button><button id="clear"></button>
    </div>
    <div id="targets"></div>
    <div id="pages" class="row"><button id="previous"></button><span id="range"></span><button id="next"></button></div>
    <details id="exact"><summary id="promptLabel"></summary><pre id="prompt"></pre></details>
    <footer>
      <p id="problem" role="alert"></p>
      <div class="row"><button id="send"></button><button id="cancel"></button></div>
    </footer>
  </main>
  <script nonce="${nonce}">(${reviewClient.toString()})();</script>
</body></html>`;
}

module.exports = { reviewHtml };
