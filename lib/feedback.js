"use strict";

const { bugs, version } = require("../package.json");

// Keep public draft URLs independent of the editor, workspace, CLI and any
// arguments supplied by other extensions. Only the user submits the issue.
function feedbackUrl(t, kind) {
  const bug = kind === "bug";
  const notice = t(
    "This issue will be public. Omit notes, prompts, logs, paths and secrets. For vulnerabilities, see SECURITY.md."
  );
  const fields = bug
    ? [
        `**${t("Steps to reproduce with sample data")}**\n1. `,
        `**${t("Expected behavior")}**\n`,
        `**${t("Actual behavior")}**\n`,
        [
          `**${t("Environment")}**`,
          `- Codex Note Helper ${version}`,
          "- VS Code: ",
          "- Codex CLI: ",
          "- OS: ",
          `- ${t("Local or remote host")}: `
        ].join("\n")
      ]
    : [
        `**${t("What are you trying to do?")}**\n`,
        `**${t("How should the feature work?")}**\n`,
        `**${t("Example using sample data (optional)")}**\n`
      ];
  const query = new URLSearchParams({
    title: (bug ? t("[Bug]") : t("[Feature request]")) + " ",
    body: [`<!-- ${notice} -->`, ...fields].join("\n\n")
  });
  return `${bugs.url}/new?${query}`;
}

async function openFeedback(vscode, t, kind) {
  const link = feedbackUrl(t, kind);
  try {
    if (await vscode.env.openExternal(vscode.Uri.parse(link))) {
      return;
    }
  } catch (_error) {
    // Some hosts reject the request instead of returning false.
  }

  const copy = t("Copy issue link");
  const choice = await vscode.window.showErrorMessage(
    t("Could not open the GitHub issue form. Copy the link to open it in your browser."),
    copy
  );
  if (choice === copy) {
    try {
      await vscode.env.clipboard.writeText(link);
    } catch (_error) {
      vscode.window.showErrorMessage(t("Could not copy the link. Open {0} in your browser.", bugs.url));
      return;
    }
    vscode.window.setStatusBarMessage(t("GitHub issue link copied."), 3000);
  }
}

module.exports = { openFeedback };
