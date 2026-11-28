import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
const css = (await readFile(new URL("../web/styles.css", import.meta.url), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
const appJs = await readFile(new URL("../web/app.js", import.meta.url), "utf8");

function ruleFor(selector) {
  const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selectors: match[1].split(",").map((entry) => entry.trim()),
    body: match[2],
  }));
  const found = blocks.filter((block) => block.selectors.includes(selector));
  return found.map((block) => block.body).join(" ");
}

test("exactly one element is sticky, so nothing can slide over anything else", () => {
  const stickyRules = [...css.matchAll(/([^{}]+)\{[^{}]*position:\s*sticky/g)].map((match) => match[1].trim());
  assert.deepEqual(stickyRules, [".sticky-head"], `unexpected sticky rules: ${stickyRules.join(", ")}`);
});

test("the menu and the toolbars are not sticky on their own", () => {
  // They used to be, both at top: 0, which made them overlap while scrolling.
  assert.doesNotMatch(ruleFor(".menu"), /position:\s*sticky/);
  assert.doesNotMatch(ruleFor(".toolbar"), /position:\s*sticky/);
});

test("the sticky header contains the menu and both control bars", () => {
  const start = html.indexOf('class="sticky-head"');
  assert.ok(start !== -1, "expected a sticky-head container");
  const end = html.indexOf("</div>", html.indexOf('id="controls-classification"'));
  const region = html.slice(start, end);
  assert.ok(region.includes('class="menu"'), "the menu belongs inside the sticky head");
  assert.ok(region.includes('id="controls-duplicates"'), "duplicates controls belong inside");
  assert.ok(region.includes('id="controls-classification"'), "classification controls belong inside");
});

test("the control bars live outside the view sections", () => {
  const duplicatesStart = html.indexOf('id="view-duplicates"');
  const duplicatesBody = html.slice(duplicatesStart, html.indexOf("</section>", duplicatesStart));
  assert.equal(duplicatesBody.includes('id="bulk-bar"'), false, "the bulk bar must not scroll with the list");
  assert.equal(duplicatesBody.includes('id="q"'), false, "the filter must stay in the sticky head");
});

test("only the controls of the visible view are shown", () => {
  assert.match(appJs, /controls-duplicates/);
  assert.match(appJs, /controls-classification/);
  assert.match(css, /\.view-controls\.hidden/);
});

test("groups are not hidden under the sticky header when scrolled into view", () => {
  assert.match(css, /scroll-margin-top/);
});
