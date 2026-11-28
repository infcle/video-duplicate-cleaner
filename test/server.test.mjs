import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { analyze } from "../src/dedup.mjs";
import { organize, readState } from "../src/organize.mjs";
import { startServer } from "../src/server.mjs";
import { writeSyntheticVideo } from "./fixtures.mjs";

let root;
let instance;
let token;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "vdc-server-"));
  for (const name of ["a.mp4", "b.mp4", "c.mp4"]) {
    await writeSyntheticVideo(join(root, name), { duration: 12, fillerBytes: 2400 });
  }
  const analysis = await analyze(root, { headTailBytes: 64, probeConcurrency: 3, hashConcurrency: 1 });
  assert.equal(analysis.groups.length, 1);
  assert.equal(analysis.groups[0].members.length, 3);
  await organize(root, analysis, { apply: true });

  instance = await startServer({ root });
  const page = await fetch(`${instance.url}`);
  const html = await page.text();
  token = /name="vdc-token" content="([^"]+)"/.exec(html)?.[1];
});

after(async () => {
  if (instance) await instance.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const post = (path, body, headers = {}) =>
  fetch(`${instance.url}${path.replace(/^\//, "")}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-vdc-token": token, ...headers },
    body: JSON.stringify(body),
  });

test("the page injects an action token", () => {
  assert.ok(token && token.length > 20);
});

test("state reports the group with all its copies", async () => {
  const response = await fetch(`${instance.url}api/state`);
  const body = await response.json();
  assert.equal(body.groups.length, 1);
  assert.equal(body.groups[0].members.length, 3);
  assert.equal(body.stats.files, 3);
});

test("a media request without Range returns the whole file", async () => {
  const groupId = (await (await fetch(`${instance.url}api/state`)).json()).groups[0].id;
  const first = (await readdir(join(root, ".vdc", "review", groupId))).find((name) => name.endsWith(".mp4"));
  const response = await fetch(`${instance.url}media/${groupId}/${encodeURIComponent(first)}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("accept-ranges"), "bytes");
  assert.equal(response.headers.get("content-type"), "video/mp4");
  await response.arrayBuffer();
});

test("a media request with Range returns 206 and the exact slice", async () => {
  const groupId = (await (await fetch(`${instance.url}api/state`)).json()).groups[0].id;
  const first = (await readdir(join(root, ".vdc", "review", groupId))).find((name) => name.endsWith(".mp4"));

  const whole = await fetch(`${instance.url}media/${groupId}/${encodeURIComponent(first)}`);
  const total = Number(whole.headers.get("content-length"));
  await whole.arrayBuffer();

  const response = await fetch(`${instance.url}media/${groupId}/${encodeURIComponent(first)}`, {
    headers: { range: "bytes=10-19" },
  });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-range"), `bytes 10-19/${total}`);
  assert.equal(Number(response.headers.get("content-length")), 10);
  await response.arrayBuffer();
});

test("a media path escaping the review folder is refused", async () => {
  const response = await fetch(`${instance.url}media/..%2F..%2Fstate.json`);
  assert.equal(response.status, 400);
});

test("a mutating request without the token is refused", async () => {
  const response = await fetch(`${instance.url}api/delete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ groupId: "same-001", name: "a.mp4" }),
  });
  assert.equal(response.status, 403);
});

test("delete moves one copy to the trash and undo brings it back", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];

  const deleted = await (await post("/api/delete", { groupId: group.id, name: group.members[0].name })).json();
  assert.equal(deleted.stats.trashed, 1);
  assert.equal(deleted.groups[0].members.length, 2);

  const restored = await (await post("/api/undo", { groupId: group.id, name: deleted.removed })).json();
  assert.equal(restored.stats.trashed, 0);
  assert.equal(restored.groups[0].members.length, 3);
});

test("when one copy is left it returns to the media folder and the group closes", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  const keep = group.members[0].name;

  for (const member of group.members.slice(1)) {
    await post("/api/delete", { groupId: group.id, name: member.name });
  }

  const after = await (await fetch(`${instance.url}api/state`)).json();
  assert.equal(after.groups.length, 0);
  const rootNames = await readdir(root);
  assert.ok(rootNames.includes(keep), `${keep} should be back in the media root`);
});

test("empty trash frees the deleted files and reports the bytes", async () => {
  const response = await (await post("/api/empty-trash", {})).json();
  assert.equal(response.stats.trashed, 0);
  assert.ok(response.freed > 0);
});

test("the persisted state matches what the API served", async () => {
  const persisted = await readState(root);
  assert.equal(persisted.groups.length, 0);
  assert.equal(persisted.trash.length, 0);
});

test("an unknown route is a 404 with a json body", async () => {
  const response = await fetch(`${instance.url}api/nope`);
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.equal(body.error.code, "not_found");
});

test("permanent delete frees the space at once and is not undoable", async () => {
  const { root: tempRoot } = { root }; // eslint-disable-line no-unused-vars
  void tempRoot;
  const fresh = await mkdtemp(join(tmpdir(), "vdc-perm-"));
  for (const name of ["p1.mp4", "p2.mp4"]) {
    await writeSyntheticVideo(join(fresh, name), { duration: 9, fillerBytes: 1800 });
  }
  const analysis = await analyze(fresh, { headTailBytes: 64, probeConcurrency: 2, hashConcurrency: 1 });
  await organize(fresh, analysis, { apply: true });

  const local = await startServer({ root: fresh });
  try {
    const page = await (await fetch(`${local.url}`)).text();
    const localToken = /name="vdc-token" content="([^"]+)"/.exec(page)?.[1];
    const state = await (await fetch(`${local.url}api/state`)).json();
    const group = state.groups[0];
    const victim = group.members[0];

    const response = await fetch(`${local.url}api/delete`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-vdc-token": localToken },
      body: JSON.stringify({ groupId: group.id, name: victim.name, permanent: true }),
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.permanent, true);
    assert.equal(body.undone, null, "a permanent delete must not offer undo");
    assert.equal(body.stats.trashed, 0, "nothing lands in the trash");
    assert.ok(body.stats.freedBytes > 0, "the freed bytes are reported");
    assert.equal(body.stats.freedBytes, victim.size);
  } finally {
    await local.close();
    await rm(fresh, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("undo after a permanent delete is impossible", async () => {
  const fresh = await mkdtemp(join(tmpdir(), "vdc-perm2-"));
  for (const name of ["q1.mp4", "q2.mp4"]) {
    await writeSyntheticVideo(join(fresh, name), { duration: 5, fillerBytes: 1200 });
  }
  const analysis = await analyze(fresh, { headTailBytes: 64, probeConcurrency: 2, hashConcurrency: 1 });
  await organize(fresh, analysis, { apply: true });

  const local = await startServer({ root: fresh });
  try {
    const page = await (await fetch(`${local.url}`)).text();
    const localToken = /name="vdc-token" content="([^"]+)"/.exec(page)?.[1];
    const state = await (await fetch(`${local.url}api/state`)).json();
    const group = state.groups[0];

    await fetch(`${local.url}api/delete`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-vdc-token": localToken },
      body: JSON.stringify({ groupId: group.id, name: group.members[0].name, permanent: true }),
    });

    const undo = await fetch(`${local.url}api/undo`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-vdc-token": localToken },
      body: JSON.stringify({ groupId: group.id, name: group.members[0].name }),
    });
    assert.equal(undo.status, 404, "there is nothing in the trash to restore");
  } finally {
    await local.close();
    await rm(fresh, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
