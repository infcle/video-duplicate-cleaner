import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { classifyRoot } from "../src/classify-job.mjs";
import { startServer } from "../src/server.mjs";
import { writeSyntheticVideo } from "./fixtures.mjs";

const appJs = await readFile(new URL("../web/app.js", import.meta.url), "utf8");
const indexHtml = await readFile(new URL("../web/index.html", import.meta.url), "utf8");

let root;
let configDir;
let instance;

before(async () => {
  configDir = await mkdtemp(join(tmpdir(), "vdc-cfg-"));
  process.env.VDC_CONFIG_DIR = configDir;
  root = await mkdtemp(join(tmpdir(), "vdc-paths-"));
  await writeSyntheticVideo(join(root, "clip.mp4"), { duration: 12, fillerBytes: 1200 });
  instance = await startServer({ root });
});

after(async () => {
  if (instance) await instance.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(configDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("classification entries carry the real path of the file", async () => {
  const result = await classifyRoot(root, {});
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].path, join(root, "clip.mp4"));
});

test("the classification view renders a path line with a copy button", () => {
  const buildRow = appJs.slice(appJs.indexOf("function buildClassRow"));
  assert.ok(buildRow.includes("entry.path"), "the row should use the path from the server");
  assert.ok(buildRow.includes("path-copy"), "the row should offer to copy the path");
  assert.ok(buildRow.includes("file-path"), "the row should reuse the path styling");
});

test("both views share one show-paths preference", () => {
  assert.match(appJs, /function syncPathToggles/);
  assert.ok(indexHtml.includes('id="path-toggle"'), "duplicates view needs a toggle");
  assert.ok(indexHtml.includes('id="c-path-toggle"'), "classification view needs a toggle");
});

test("the toggle re-renders both views so they never disagree", () => {
  const toggle = appJs.slice(appJs.indexOf('$("path-toggle").addEventListener'));
  assert.ok(toggle.includes("renderDuplicates()"));
  assert.ok(toggle.includes("renderClassification()"));
});
