import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { analyze } from "../src/dedup.mjs";
import { startServer } from "../src/server.mjs";
import { writeSyntheticVideo } from "./fixtures.mjs";

const appJs = await readFile(new URL("../web/app.js", import.meta.url), "utf8");
const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
const css = (await readFile(new URL("../web/styles.css", import.meta.url), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");

let root;
let instance;
let token;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "vdc-feedback-"));
  for (let index = 0; index < 40; index += 1) {
    await writeSyntheticVideo(join(root, `v${index}.mp4`), { duration: 8, fillerBytes: 900 + index * 300 });
  }
  instance = await startServer({ root });
  const page = await (await fetch(`${instance.url}`)).text();
  token = /name="vdc-token" content="([^"]+)"/.exec(page)?.[1];
});

afterEach(async () => {
  if (instance) await instance.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("progress is reported far more often than every few hundred files", async () => {
  // Reporting every 200 files meant a large folder showed nothing for minutes.
  const seen = new Set();
  await analyze(root, {}, ({ done, total }) => {
    if (total > 1) seen.add(`${done}/${total}`);
  });
  assert.ok(seen.size >= 2, `expected intermediate progress, saw ${[...seen].join(", ")}`);
});

test("a phase with no work is never announced", async () => {
  const phases = new Set();
  await analyze(root, {}, ({ phase, done, total }) => {
    if (total === 0) phases.add(phase);
  });
  assert.equal(phases.size, 0, `these phases had no work: ${[...phases].join(", ")}`);
});

test("a running scan is visible from the shared activity strip", async () => {
  const started = await fetch(`${instance.url}api/scan`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-vdc-token": token },
    body: "{}",
  });
  assert.equal(started.status, 202);

  const scan = await (await fetch(`${instance.url}api/scan`)).json();
  assert.equal(scan.running, true);
  assert.equal(typeof scan.elapsedMs, "number");

  for (;;) {
    const current = await (await fetch(`${instance.url}api/scan`)).json();
    if (!current.running) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
});

test("the activity strip exists outside every view", () => {
  const stripAt = html.indexOf('id="activity"');
  const dashboardAt = html.indexOf('id="view-dashboard"');
  assert.ok(stripAt !== -1, "expected an activity strip");
  assert.ok(stripAt < dashboardAt, "the strip must live in the sticky head, not inside a view");
});

test("a job with no total animates instead of showing a frozen zero", () => {
  assert.match(appJs, /indeterminate/);
  assert.match(css, /@keyframes activity-sweep/);
  assert.match(css, /activity-fill\.indeterminate/);
});

test("the scan button is disabled before the request is sent", () => {
  const start = appJs.slice(appJs.indexOf("async function startScan"));
  const disableAt = start.indexOf("button.disabled = true");
  const requestAt = start.indexOf('await api("/api/scan"');
  assert.ok(disableAt !== -1, "the button should be disabled immediately");
  assert.ok(disableAt < requestAt, "disabling must happen before the request");
});

test("starting and finishing are announced", () => {
  assert.match(appJs, /Scan started/);
  assert.match(appJs, /Scan finished/);
});

test("a scan of a different folder is named, so the numbers are not confusing", () => {
  const block = appJs.slice(appJs.indexOf("function renderActivity"));
  assert.ok(block.includes("job.root !== state.root"));
});

test("the panel is announced to assistive technology", () => {
  assert.match(html, /role="status"/);
  assert.match(html, /aria-live="polite"/);
});
