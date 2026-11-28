import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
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
let configDir;

const post = (path, body) =>
  fetch(`${instance.url}${path.replace(/^\//, "")}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-vdc-token": token },
    body: JSON.stringify(body ?? {}),
  });

async function freshReview(count = 3) {
  const dir = await mkdtemp(join(tmpdir(), "vdc-actions-"));
  for (let index = 0; index < count; index += 1) {
    await writeSyntheticVideo(join(dir, `dup-${index}.mp4`), { duration: 11, width: 1280, height: 720, fillerBytes: 2000 });
  }
  const analysis = await analyze(dir, { headTailBytes: 64, probeConcurrency: 2, hashConcurrency: 1 });
  await organize(dir, analysis, { apply: true });
  return dir;
}

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), "vdc-cfg-"));
  process.env.VDC_CONFIG_DIR = configDir;
  root = await freshReview();
  instance = await startServer({ root });
  const page = await (await fetch(`${instance.url}`)).text();
  token = /name="vdc-token" content="([^"]+)"/.exec(page)?.[1];
});

afterEach(async () => {
  if (instance) await instance.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(configDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("every member reports its real path on disk", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  for (const member of state.groups[0].members) {
    assert.equal(typeof member.path, "string");
    assert.ok(member.path.endsWith(member.name));
    assert.ok(member.path.includes(".vdc"));
  }
});

test("diagnose reports a healthy file without inventing problems", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  const response = await post("/api/diagnose", { groupId: group.id, name: group.members[0].name });
  assert.equal(response.status, 200);
  const facts = await response.json();
  assert.equal(facts.exists, true);
  assert.equal(facts.readable, true);
  assert.equal(facts.parseable, true);
  assert.ok(facts.size > 0);
  assert.deepEqual(facts.problems, []);
});

test("diagnose names the problem when the file is gone", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  const victim = group.members[0].name;
  // Move the file away behind the tool's back, as a manual deletion would.
  await rm(join(root, ".vdc", "review", group.id, victim));

  const facts = await (await post("/api/diagnose", { groupId: group.id, name: victim })).json();
  assert.equal(facts.exists, false);
  assert.ok(facts.problems.some((problem) => problem.includes("not where the state says")));
});

test("bulk trash removes several copies and reports each one", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  const items = group.members.map((member) => ({ groupId: group.id, name: member.name }));

  const result = await (await post("/api/delete-bulk", { items, permanent: false })).json();
  assert.equal(result.removed, items.length);
  assert.equal(result.failed, 0);
  assert.equal(result.stats.trashed, items.length);
  assert.equal(result.groups.length, 0, "the group is gone once every copy left");
});

test("bulk permanent delete frees the bytes and reports them", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  const items = group.members.slice(0, 2).map((member) => ({ groupId: group.id, name: member.name }));
  const expected = group.members.slice(0, 2).reduce((sum, member) => sum + member.size, 0);

  const result = await (await post("/api/delete-bulk", { items, permanent: true })).json();
  assert.equal(result.removed, 2);
  assert.equal(result.freed, expected);
  assert.equal(result.stats.trashed, 0, "a permanent delete never uses the trash");
});

test("a bulk action with an unknown item reports it instead of failing everything", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  const items = [
    { groupId: group.id, name: group.members[0].name },
    { groupId: "nope", name: "missing.mp4" },
  ];
  const result = await (await post("/api/delete-bulk", { items, permanent: false })).json();
  assert.equal(result.removed, 1);
  assert.equal(result.failed, 1);
  assert.ok(result.results.some((entry) => entry.ok === false && entry.reason === "no_group"));
});

test("deleting a file that is being streamed does not kill the server", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  const target = group.members[0].name;

  // Open the media stream and leave it unread, exactly like a player that has
  // started buffering.
  const stream = await fetch(`${instance.url}media/${group.id}/${encodeURIComponent(target)}`, {
    headers: { range: "bytes=0-" },
  });
  assert.equal(stream.status, 206);

  const deleted = await post("/api/delete", { groupId: group.id, name: target });
  assert.equal(deleted.status, 200);

  // The process must still serve requests after the stream was interrupted.
  const alive = await fetch(`${instance.url}api/state`);
  assert.equal(alive.status, 200);
  await stream.body?.cancel().catch(() => {});
});

test("a bulk request without items is refused", async () => {
  const response = await post("/api/delete-bulk", { items: [] });
  assert.equal(response.status, 400);
});

test("bulk actions require the token", async () => {
  const response = await fetch(`${instance.url}api/delete-bulk`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ items: [{ groupId: "x", name: "y" }] }),
  });
  assert.equal(response.status, 403);
});
