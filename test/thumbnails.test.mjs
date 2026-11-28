import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { analyze } from "../src/dedup.mjs";
import { organize } from "../src/organize.mjs";
import { startServer } from "../src/server.mjs";
import { writeSyntheticVideo } from "./fixtures.mjs";

let root;
let instance;
let token;

const post = (path, body) =>
  fetch(`${instance.url}${path.replace(/^\//, "")}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-vdc-token": token },
    body: JSON.stringify(body ?? {}),
  });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "vdc-thumb-"));
  for (const name of ["a.mp4", "b.mp4"]) {
    await writeSyntheticVideo(join(root, name), { duration: 20, fillerBytes: 2400 });
  }
  const analysis = await analyze(root, { headTailBytes: 64, probeConcurrency: 2, hashConcurrency: 1 });
  await organize(root, analysis, { apply: true });
  instance = await startServer({ root });
  const page = await (await fetch(`${instance.url}`)).text();
  token = /name="vdc-token" content="([^"]+)"/.exec(page)?.[1];
});

afterEach(async () => {
  if (instance) await instance.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** A 1x1 JPEG, which is all the endpoint needs to store a valid image. */
const JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";

test("a thumbnail is absent before anything generates it", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  const response = await fetch(
    `${instance.url}api/thumb?groupId=${group.id}&name=${encodeURIComponent(group.members[0].name)}`,
  );
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, "no_thumb");
});

test("a generated thumbnail is stored and served back as a jpeg", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  const name = group.members[0].name;

  const saved = await post("/api/thumb", { groupId: group.id, name, dataUrl: JPEG });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).saved, true);

  const response = await fetch(`${instance.url}api/thumb?groupId=${group.id}&name=${encodeURIComponent(name)}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/jpeg");
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes[0], 0xff, "a JPEG starts with 0xFF");
  assert.equal(bytes[1], 0xd8, "and continues with 0xD8");
});

test("the thumbnail lands inside the state folder, not next to the videos", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  await post("/api/thumb", { groupId: group.id, name: group.members[0].name, dataUrl: JPEG });
  assert.ok(existsSync(join(root, ".vdc", "thumbs")), "expected a thumbs folder under .vdc");
});

test("a payload that is not a jpeg data url is refused", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  const response = await post("/api/thumb", { groupId: group.id, name: group.members[0].name, dataUrl: "data:text/html;base64,AAA" });
  assert.equal(response.status, 400);
});

test("an unknown file cannot be used to write outside the cache", async () => {
  const response = await post("/api/thumb", { groupId: "nope", name: "x.mp4", dataUrl: JPEG });
  assert.equal(response.status, 404);
});

test("saving a thumbnail requires the token", async () => {
  const response = await fetch(`${instance.url}api/thumb`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ groupId: "x", name: "y", dataUrl: JPEG }),
  });
  assert.equal(response.status, 403);
});

test("the interface generates covers lazily and caches them", async () => {
  const appJs = await readFile(new URL("../web/app.js", import.meta.url), "utf8");
  assert.match(appJs, /IntersectionObserver/, "covers must wait until a group is on screen");
  assert.match(appJs, /function thumbnailFor/);
  assert.match(appJs, /function generateAndStore/);
  assert.match(appJs, /canvas\.toDataURL\("image\/jpeg"/);
  // A failure to draw a frame is a placeholder, never an exception.
  assert.match(appJs, /probe\.onerror/);
});
