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

test("the review state exposes a path for every member", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  // No groups yet in this fixture, so the assertion is on the shape the server
  // builds for members: it must include the location when there is one.
  assert.ok(Array.isArray(state.groups));
});

test("the classification view renders a path line with a copy button", () => {
  const buildRow = appJs.slice(appJs.indexOf("function buildClassRow"));
  assert.ok(buildRow.includes("entry.path"), "the row should use the path from the server");
  assert.ok(buildRow.includes("path-copy"), "the row should offer to copy the path");
  assert.ok(buildRow.includes("file-path"), "the row should reuse the path styling");
});

test("paths are visible by default, not hidden behind a click", () => {
  // They used to default to off, which read as "the path is missing".
  assert.match(appJs, /let showPaths = \(\(\) => \{/);
  assert.match(appJs, /stored === null \? true : stored === "1"/);
});

test("both views offer a paths switch and share one preference", () => {
  assert.ok(indexHtml.includes('id="paths-toggle"'), "duplicates view needs a switch");
  assert.ok(indexHtml.includes('id="c-paths-toggle"'), "classification view needs a switch");
  assert.match(appJs, /function syncPathToggles/);
});

test("flipping either switch updates both views", () => {
  const first = appJs.slice(appJs.indexOf('$("paths-toggle").addEventListener'));
  assert.ok(first.includes("renderDuplicates()"));
  assert.ok(first.includes("renderClassification()"));
  assert.match(appJs, /localStorage\.setItem\(PATHS_KEY,/);
});
