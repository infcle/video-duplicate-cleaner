import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { analyze } from "../src/dedup.mjs";
import {
  emptyExclusions,
  excludeFile,
  excludeGroup,
  filterExcludedAnalysis,
  isExcludedGroup,
  organize,
  readState,
} from "../src/organize.mjs";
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
  root = await mkdtemp(join(tmpdir(), "vdc-excl-"));
  for (const name of ["a.mp4", "b.mp4", "c.mp4"]) {
    await writeSyntheticVideo(join(root, name), { duration: 15, fillerBytes: 2200 });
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

test("a group can be marked as not duplicates, and its files return untouched", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  const names = group.members.map((member) => member.name);

  const result = await (await post("/api/exclude", { groupId: group.id })).json();
  assert.equal(result.groups.length, 0);
  assert.equal(result.exclusions.groups, 1);

  for (const name of names) {
    assert.ok(existsSync(join(root, name)), `${name} should be back in the media folder`);
  }
});

test("a single file can be excluded without dismissing the whole group", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  const victim = group.members[0].name;

  const result = await (await post("/api/exclude", { groupId: group.id, name: victim })).json();
  assert.equal(result.exclusions.files, 1);
  assert.ok(existsSync(join(root, victim)), "the excluded file goes back to the folder");
  const remaining = result.groups[0];
  assert.equal(remaining.members.some((member) => member.name === victim), false);
});

test("excluding down to one copy settles the survivor back into the folder", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  const [first, second, third] = group.members.map((member) => member.name);

  await post("/api/exclude", { groupId: group.id, name: first });
  const result = await (await post("/api/exclude", { groupId: group.id, name: second })).json();

  assert.equal(result.groups.length, 0, "the group is gone");
  assert.ok(existsSync(join(root, third)), "the survivor returned to the media folder");
});

test("the decision survives a rescan", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];

  // Put the files back in the folder first, as dismissing the group does.
  await post("/api/exclude", { groupId: group.id });

  // A fresh analysis of the same folder finds them again...
  const fresh = await analyze(root, { headTailBytes: 64, probeConcurrency: 2, hashConcurrency: 1 });
  assert.ok(fresh.groups.length > 0, "the files are still identical on disk");

  // ...but the stored decision filters the group out.
  const stored = await readState(root);
  const filtered = filterExcludedAnalysis(fresh, stored.excluded);
  assert.equal(filtered.groups.length, 0, "an excluded group must not come back");
});

test("an identical group is remembered by its hash, so a rename cannot revive it", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  const group = state.groups[0];
  await post("/api/exclude", { groupId: group.id });

  const stored = await readState(root);
  const fake = {
    kind: "identical",
    sha256: group.sha256,
    members: [{ name: "renamed-one.mp4" }, { name: "renamed-two.mp4" }],
  };
  assert.equal(isExcludedGroup(fake, stored.excluded), true);
});

test("restoring clears every decision", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  await post("/api/exclude", { groupId: state.groups[0].id });
  const cleared = await (await post("/api/exclude/clear", {})).json();
  assert.deepEqual(cleared.exclusions, { files: 0, groups: 0 });
  const stored = await readState(root);
  assert.deepEqual(stored.excluded, emptyExclusions());
});

test("an exclusion requires the action token", async () => {
  const response = await fetch(`${instance.url}api/exclude`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ groupId: "x" }),
  });
  assert.equal(response.status, 403);
});

test("helping functions never mark an unrelated group", () => {
  const exclusions = emptyExclusions();
  excludeFile({ excluded: exclusions }, { name: "only-this.mp4", size: 1 });
  const other = { kind: "identical", sha256: "abc", members: [{ name: "one.mp4" }, { name: "two.mp4" }] };
  assert.equal(isExcludedGroup(other, exclusions), false);
});

test("the state file is the storage: no database is involved", async () => {
  const state = await (await fetch(`${instance.url}api/state`)).json();
  await post("/api/exclude", { groupId: state.groups[0].id });
  const raw = JSON.parse(await readFile(join(root, ".vdc", "state.json"), "utf8"));
  assert.ok(Array.isArray(raw.excluded.groups));
  assert.equal(raw.excluded.groups.length, 1);
  assert.equal(existsSync(join(root, ".vdc", "state.sqlite")), false);
});

test("excluding a whole group is recorded once, not once per file", () => {
  const state = { groups: [] };
  excludeGroup(state, { kind: "near", sha256: null, members: [{ name: "x" }, { name: "y" }] });
  assert.equal(state.excluded.groups.length, 1);
  assert.deepEqual(state.excluded.groups[0].names, ["x", "y"]);
});
