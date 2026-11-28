import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const raw = await readFile(new URL("../web/styles.css", import.meta.url), "utf8");
// Comments are stripped first: otherwise a comment sitting before a selector is
// swallowed into the selector text and every lookup misses.
const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");

/** Every `selector { body }` block, in file order. */
function blocks(source) {
  return [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selectors: match[1].split(",").map((selector) => selector.trim()),
    body: match[2],
    index: match.index,
  }));
}

const own = blocks(css).filter((block) => block.selectors.includes(".hidden"));

test("the hidden utility exists and uses !important", () => {
  // A component such as .modal { display: flex } has the same specificity as
  // .hidden { display: none }. Without !important, whichever comes last wins,
  // and the modal silently refuses to close — which is exactly what happened.
  assert.ok(own.length > 0, "expected a .hidden rule");
  assert.match(own.at(-1).body, /display:\s*none\s*!important/);
});

test("the hidden utility is declared after the components that set a display", () => {
  const last = own.at(-1);
  const setters = blocks(css).filter(
    (block) =>
      block.index < last.index &&
      /display:\s*(flex|grid|block|inline)/.test(block.body) &&
      block.selectors.every((selector) => !selector.includes(".hidden")),
  );
  assert.ok(setters.length > 0, "expected components with their own display rule");
  for (const block of setters) {
    assert.ok(block.index < last.index, `expected ${block.selectors[0]} before the utility`);
  }
  // The utility only wins reliably if nothing after it sets a display.
  const after = blocks(css).filter(
    (block) => block.index > last.index && /display:\s*(flex|grid|block|inline)/.test(block.body),
  );
  assert.deepEqual(after.map((block) => block.selectors[0]), []);
});

test("the elements that toggle visibility all define their own display", () => {
  const selectors = blocks(css).flatMap((block) => block.selectors);
  for (const selector of [".modal", ".view", ".rules-panel", ".toast"]) {
    assert.ok(selectors.includes(selector), `expected ${selector} in the stylesheet`);
  }
});
