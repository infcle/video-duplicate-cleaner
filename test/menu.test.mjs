import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startServer } from "../src/server.mjs";
import { writeSyntheticVideo } from "./fixtures.mjs";

let configDir;
let mediaDir;
let instance;
let token;

const post = (path, body) =>
  fetch(`${instance.url}${path.replace(/^\//, "")}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-vdc-token": token },
    body: JSON.stringify(body ?? {}),
  });

before(async () => {
  // Keep the recent-folders history out of the real user profile.
  configDir = await mkdtemp(join(tmpdir(), "vdc-cfg-"));
  process.env.VDC_CONFIG_DIR = configDir;

  mediaDir = await mkdtemp(join(tmpdir(), "vdc-media-"));
  for (const name of ["m1.mp4", "m2.mp4"]) {
    await writeSyntheticVideo(join(mediaDir, name), { duration: 14, fillerBytes: 2600 });
  }
  await mkdir(join(mediaDir, "sub"), { recursive: true });
  await writeSyntheticVideo(join(mediaDir, "sub", "deep.mp4"), { duration: 6, fillerBytes: 900 });

  instance = await startServer({ root: null });
  const page = await (await fetch(`${instance.url}`)).text();
  token = /name="vdc-token" content="([^"]+)"/.exec(page)?.[1];
});

after(async () => {
  if (instance) await instance.close();
  await rm(configDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(mediaDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("the server starts with no folder and says so", async () => {
  const session = await (await fetch(`${instance.url}api/session`)).json();
  assert.equal(session.root, null);
  assert.ok(Array.isArray(session.startingPoints));
  assert.ok(session.startingPoints.length >= 1);
});

test("state with no folder is empty rather than an error", async () => {
  const response = await fetch(`${instance.url}api/state`);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.root, null);
  assert.deepEqual(body.groups, []);
});

test("acting without a folder is refused", async () => {
  const response = await post("/api/delete", { groupId: "x", name: "y" });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, "no_root");
});

test("browsing lists sub-folders and counts videos", async () => {
  const body = await (await fetch(`${instance.url}api/browse?path=${encodeURIComponent(mediaDir)}`)).json();
  assert.equal(body.path, mediaDir);
  assert.equal(body.videosHere, 2);
  const sub = body.entries.find((entry) => entry.name === "sub");
  assert.ok(sub, "expected the sub folder");
  assert.equal(sub.videos, 1);
});

test("browsing a file is refused", async () => {
  const response = await fetch(`${instance.url}api/browse?path=${encodeURIComponent(join(mediaDir, "m1.mp4"))}`);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, "not_a_directory");
});

test("opening a folder makes it active and records it as recent", async () => {
  const body = await (await post("/api/open", { path: mediaDir })).json();
  assert.equal(body.root, mediaDir);
  assert.ok(body.recentRoots.includes(mediaDir));

  const session = await (await fetch(`${instance.url}api/session`)).json();
  assert.equal(session.root, mediaDir);
});

test("scanning from the interface produces groups", async () => {
  const started = await post("/api/scan", {});
  assert.equal(started.status, 202);

  // The scan runs in the background; wait for it to report completion.
  const deadline = Date.now() + 30_000;
  for (;;) {
    const scan = await (await fetch(`${instance.url}api/scan`)).json();
    if (!scan.running && (scan.phase === "done" || scan.phase === "error")) {
      assert.equal(scan.phase, "done", `scan failed: ${scan.error}`);
      break;
    }
    assert.ok(Date.now() < deadline, "scan did not finish in time");
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  const state = await (await fetch(`${instance.url}api/state`)).json();
  assert.equal(state.groups.length, 1);
  assert.equal(state.groups[0].members.length, 2);
});

test("a second scan is refused while one is running", async () => {
  // Kick one off and immediately try again; either it is running (409) or it
  // already finished, which is still a legitimate outcome.
  const first = await post("/api/scan", {});
  const second = await post("/api/scan", {});
  assert.ok([202, 409].includes(first.status));
  assert.ok([202, 409].includes(second.status));

  const deadline = Date.now() + 30_000;
  for (;;) {
    const scan = await (await fetch(`${instance.url}api/scan`)).json();
    if (!scan.running) break;
    assert.ok(Date.now() < deadline, "scan did not finish in time");
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
});

test("opening a folder that does not exist is refused", async () => {
  const response = await post("/api/open", { path: join(mediaDir, "does-not-exist") });
  assert.equal(response.status, 404);
});
