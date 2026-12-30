"use strict";

const { applyGeneratedSectionUpdates, getHeadingStates, toggleHeadingLock } = require("./noteParser");
const { validateOptions } = require("./settings");

function createDemo(t) {
  const title = t("Transformer notes");
  const samples = new Map([
    [t("Self-attention"), t("Each token weighs other tokens to build its next representation.")],
    [t("KV cache"), t("Reuse keys and values from previous tokens.")],
    [t("Speculative decoding"), t("A small model drafts, a larger one verifies.")]
  ]);
  const outline = [`# ${title}`, ...[...samples.keys()].map((name) => `## ${name}`)].join("\n\n") + "\n";
  const first = getHeadingStates(outline).find((section) => section.level === 2);
  const edited = applyGeneratedSectionUpdates(outline, [first], [{
    id: first.id,
    content: t("My edit — link a pronoun back to its noun.")
  }]);
  const locked = toggleHeadingLock(edited.text, first.lineIndex);
  return {
    title,
    content: locked.text,
    options: validateOptions({ mode: "general", headingLevel: 2 }),
    supports(section) {
      return section.level === 2 && samples.has(section.title);
    },
    generate(targets) {
      return {
        updates: targets.map((section, targetIndex) => ({
          targetIndex, markdown: samples.get(section.title)
        })),
        warnings: []
      };
    }
  };
}

module.exports = { createDemo };
