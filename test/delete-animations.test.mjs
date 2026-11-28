import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const appJs = await readFile(new URL("../web/app.js", import.meta.url), "utf8");
const css = (await readFile(new URL("../web/styles.css", import.meta.url), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");

const deleteMemberSource = appJs.slice(appJs.indexOf("async function deleteMember"));
const bulkDeleteSource = appJs.slice(appJs.indexOf("async function bulkDelete"));

test("a delete marks the row as pending before the request", () => {
  // The pending state must be set before awaiting the server, or a slow disk
  // looks like a dead button.
  assert.match(appJs, /function markPending/);
  const pendingAt = deleteMemberSource.indexOf("markPending(");
  const awaitAt = deleteMemberSource.indexOf('await api("/api/delete"');
  assert.ok(pendingAt !== -1, "deleteMember should mark the row pending");
  assert.ok(pendingAt < awaitAt, "the pending mark must happen before the request");
});

test("the row animates away before the list is rebuilt", () => {
  const animateAt = deleteMemberSource.indexOf("animateRowsAway(");
  const renderAt = deleteMemberSource.indexOf("renderAll()");
  assert.ok(animateAt !== -1, "deleteMember should animate the row");
  assert.ok(animateAt < renderAt, "the animation must run before the re-render that removes the row");
});

test("bulk delete animates every affected row", () => {
  assert.ok(bulkDeleteSource.includes("markPending(items)"), "bulk should mark the selection pending");
  assert.ok(bulkDeleteSource.includes("animateRowsAway(items)"), "bulk should animate the selection away");
});

test("rows carry a key so they can be located for animation", () => {
  assert.ok(appJs.includes("dataset.key = key"), "each row should store its selection key");
  assert.match(appJs, /function rowsFor/);
});

test("the stylesheet defines the pending, leaving and counter animations", () => {
  assert.match(css, /\.file\.deleting\s*\{/);
  assert.match(css, /@keyframes row-pending/);
  assert.match(css, /\.file\.removing\s*\{/);
  assert.match(css, /@keyframes row-out/);
  assert.match(css, /@keyframes counter-bump/);
});

test("the result toast states success or failure explicitly", () => {
  assert.ok(appJs.includes('"ok"'), "a success toast should be marked");
  assert.ok(appJs.includes('"err"'), "a failure toast should be marked");
  assert.match(css, /\.toast\.ok/);
  assert.match(css, /\.toast\.err/);
});

test("the animations respect prefers-reduced-motion", () => {
  assert.match(css, /prefers-reduced-motion[\s\S]*?\.file\.deleting/);
});
