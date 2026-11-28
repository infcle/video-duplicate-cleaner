import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startServer } from "../src/server.mjs";

const web = (name) => new URL(`../web/${name}`, import.meta.url);

const appJs = await readFile(web("app.js"), "utf8");
const confirmJs = await readFile(web("confirm.js"), "utf8");
const indexHtml = await readFile(web("index.html"), "utf8");

let configDir;
let instance;

before(async () => {
  configDir = await mkdtemp(join(tmpdir(), "vdc-cfg-"));
  process.env.VDC_CONFIG_DIR = configDir;
  instance = await startServer({ root: null });
});

after(async () => {
  if (instance) await instance.close();
  await rm(configDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("no destructive action uses the blocking window.confirm", () => {
  // window.confirm cannot show the file path, cannot be styled, and blocks the
  // whole page. Every destructive question goes through the modal instead.
  assert.equal(/window\.confirm/.test(appJs), false, "app.js must not call window.confirm");
  assert.ok(appJs.includes("vdcConfirm"), "app.js should ask through vdcConfirm");
});

test("every destructive path asks through the modal", () => {
  const calls = [...appJs.matchAll(/vdcConfirm\(/g)].length;
  assert.ok(calls >= 3, `expected the permanent delete, the bulk action and empty trash to ask, saw ${calls}`);
});

test("the dialog is loaded before the script that uses it", () => {
  const confirmAt = indexHtml.indexOf("/confirm.js");
  const appAt = indexHtml.indexOf("/app.js");
  assert.ok(confirmAt !== -1, "index.html must load confirm.js");
  assert.ok(confirmAt < appAt, "confirm.js must load before app.js");
});

test("the dialog focuses the safe answer first", () => {
  // A stray Enter must not delete: focus starts on cancel.
  assert.match(confirmJs, /cancel\.focus\(\)/);
  assert.match(confirmJs, /Escape/);
});

test("the dialog answers false when dismissed, never undefined", () => {
  assert.match(confirmJs, /new Promise\(\(resolve\) =>/);
  assert.match(confirmJs, /settle\(false\)/);
});

test("the confirm script is served with a javascript content type", async () => {
  const response = await fetch(`${instance.url}confirm.js`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /javascript/);
  const body = await response.text();
  assert.ok(body.includes("vdcConfirm"));
});

test("only known assets are served from the web folder", async () => {
  const response = await fetch(`${instance.url}package.json`);
  assert.equal(response.status, 404);
});
