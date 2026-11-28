import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { adoptLegacy, hasLegacyLayout } from "../src/adopt.mjs";
import { writeSyntheticVideo } from "./fixtures.mjs";

const dirs = [];

async function legacyFixture(groups) {
  const root = await mkdtemp(join(tmpdir(), "vdc-adopt-"));
  dirs.push(root);
  await mkdir(join(root, "_duplicados"), { recursive: true });
  for (const group of groups) {
    await mkdir(join(root, "_duplicados", group.id), { recursive: true });
    for (const member of group.members) {
      await writeSyntheticVideo(join(root, "_duplicados", group.id, member.name), member.video);
    }
  }
  await writeFile(join(root, "_duplicados", "restructure-manifest.json"), JSON.stringify({ groups }));
  return root;
}

afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop(), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("a legacy layout is detected", async () => {
  const root = await legacyFixture([
    { id: "exact-001", kind: "exacto", evidence: "identical SHA-256 abc…", members: [{ name: "a.mp4", video: {} }, { name: "b.mp4", video: {} }] },
  ]);
  assert.equal(hasLegacyLayout(root), true);
});

test("a broken evidence sentence is rebuilt from member metadata", async () => {
  const root = await legacyFixture([
    {
      id: "near-001",
      kind: "casi-duplicado",
      evidence: "misma duración ? y resolución undefinedxundefined",
      members: [
        { name: "a.mp4", video: { duration: 30, width: 640, height: 480, fillerBytes: 1200 }, size: 1200 },
        { name: "b.mp4", video: { duration: 30, width: 640, height: 480, fillerBytes: 1500 }, size: 1500 },
      ],
    },
  ]);

  const result = await adoptLegacy(root, { apply: false });
  const group = result.state.groups[0];
  assert.match(group.evidence, /same duration ~0m30s and resolution 640x480/);
  assert.doesNotMatch(group.evidence, /undefined/);
});

test("a healthy evidence sentence is preserved verbatim", async () => {
  const root = await legacyFixture([
    {
      id: "exact-001",
      kind: "exacto",
      evidence: "byte-for-byte equal, verified twice",
      members: [{ name: "a.mp4", video: {} }, { name: "b.mp4", video: {} }],
    },
  ]);

  const result = await adoptLegacy(root, { apply: false });
  assert.equal(result.state.groups[0].evidence, "byte-for-byte equal, verified twice");
});

test("adopting without apply moves nothing", async () => {
  const root = await legacyFixture([
    { id: "exact-001", kind: "exacto", evidence: "identical SHA-256 abc…", members: [{ name: "a.mp4", video: {} }, { name: "b.mp4", video: {} }] },
  ]);
  const result = await adoptLegacy(root, { apply: false });
  assert.equal(result.moves.length, 2);
  assert.equal(result.applied, 0);
});

test("a group that lost copies is not adopted", async () => {
  const root = await legacyFixture([
    { id: "exact-001", kind: "exacto", evidence: "identical SHA-256 abc…", members: [{ name: "a.mp4", video: {} }, { name: "gone.mp4", video: {} }] },
  ]);
  await rm(join(root, "_duplicados", "exact-001", "gone.mp4"));

  const result = await adoptLegacy(root, { apply: false });
  assert.equal(result.state.groups.length, 0);
  assert.ok(result.skipped.some((entry) => entry.name === "gone.mp4"));
});
