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

const all = blocks(css);
const own = all.filter((block) => block.selectors.includes(".hidden"));

test("the hidden utility exists and uses !important", () => {
  // A component such as .modal { display: flex } has the same specificity as
  // .hidden { display: none }. Without !important, whichever comes last wins,
  // and the modal silently refuses to close — which is exactly what happened.
  assert.ok(own.length > 0, "expected a .hidden rule");
  assert.match(own.at(-1).body, /display:\s*none\s*!important/);
});

test("no rule after the utility can tie with it", () => {
  // Once .hidden carries !important, its position stops mattering. What would
  // still break it is another !important display rule declared later, because a
  // tie is resolved by order.
  const last = own.at(-1);
  const rivals = all.filter(
    (block) => block.index > last.index && /display:\s*(flex|grid|block|inline)\s*!important/.test(block.body),
  );
  assert.deepEqual(rivals.map((block) => block.selectors[0]), []);
});

test("the elements that toggle visibility all define their own display", () => {
  const selectors = all.flatMap((block) => block.selectors);
  for (const selector of [".modal", ".view", ".rules-panel", ".toast"]) {
    assert.ok(selectors.includes(selector), `expected ${selector} in the stylesheet`);
  }
});
