import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const appJs = await readFile(new URL("../web/app.js", import.meta.url), "utf8");
const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
const css = (await readFile(new URL("../web/styles.css", import.meta.url), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");

test("the interface offers a covers switch", () => {
  assert.ok(html.includes('id="covers-toggle"'), "expected a covers checkbox");
  assert.ok(html.includes('type="checkbox"'), "the switch is a checkbox for keyboard support");
  assert.match(css, /\.switch-track/);
  assert.match(css, /\.switch input:focus-visible/);
});

test("nothing is read from disk while covers are switched off", () => {
  // The guard must wrap the observer, not sit inside the callback, or the file
  // would still be opened on scroll.
  const build = appJs.slice(appJs.indexOf("function buildGroup"), appJs.indexOf("function play("));
  assert.ok(build.includes("showCovers"), "buildGroup must check the switch");
  const guardIndex = build.indexOf("showCovers");
  const observeIndex = build.indexOf("IntersectionObserver");
  assert.ok(guardIndex !== -1 && observeIndex !== -1);
  assert.ok(guardIndex < observeIndex, "the switch must be checked before observing");
});

test("the choice survives a reload", () => {
  assert.match(appJs, /localStorage\.getItem\(COVERS_KEY\)/);
  assert.match(appJs, /localStorage\.setItem\(COVERS_KEY,/);
  assert.match(appJs, /function persistCovers/);
});

test("storage being unavailable does not break the page", () => {
  // Private browsing can throw on localStorage access.
  const block = appJs.slice(appJs.indexOf("const COVERS_KEY"), appJs.indexOf("function persistCovers"));
  assert.match(block, /catch/);
});

test("turning it off re-renders so existing posters go away", () => {
  const handler = appJs.slice(appJs.indexOf('$("covers-toggle").addEventListener'));
  assert.ok(handler.includes("renderDuplicates()"));
});

test("the label reflects the state", () => {
  assert.match(appJs, /function syncCoversSwitch/);
  assert.match(appJs, /Covers on/);
  assert.match(appJs, /Covers off/);
});
