import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { analyze } from "../src/dedup.mjs";
import { writeSyntheticVideo } from "./fixtures.mjs";

const dirs = [];

async function freshDir() {
  const dir = await mkdtemp(join(tmpdir(), "vdc-dedup-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop(), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

// A tiny head/tail window is enough for these synthetic files and keeps the
// suite fast; the real defaults are tuned for multi-gigabyte media.
function scan(dir, options = {}) {
  return analyze(dir, { headTailBytes: 64, probeConcurrency: 4, hashConcurrency: 1, ...options });
}

test("two byte-identical files form one identical group", async () => {
  const dir = await freshDir();
  await writeSyntheticVideo(join(dir, "copy-a.mp4"), { duration: 10, fillerBytes: 2000 });
  await writeSyntheticVideo(join(dir, "copy-b.mp4"), { duration: 10, fillerBytes: 2000 });

  const report = await scan(dir);
  assert.equal(report.groups.length, 1);
  assert.equal(report.groups[0].kind, "identical");
  assert.equal(report.groups[0].members.length, 2);
  assert.match(report.groups[0].evidence, /identical SHA-256/);
});

test("a group may hold more than two copies", async () => {
  const dir = await freshDir();
  for (const name of ["one.mp4", "two.mp4", "three.mp4", "four.mp4"]) {
    await writeSyntheticVideo(join(dir, name), { duration: 7, fillerBytes: 3000 });
  }

  const report = await scan(dir);
  assert.equal(report.groups.length, 1);
  assert.equal(report.groups[0].members.length, 4);
  assert.equal(report.stats.filesInGroups, 4);
});

test("same duration and resolution with different bytes is a near duplicate", async () => {
  const dir = await freshDir();
  await writeSyntheticVideo(join(dir, "small.mp4"), { duration: 20, width: 1280, height: 720, fillerBytes: 4000 });
  await writeSyntheticVideo(join(dir, "big.mp4"), { duration: 20, width: 1280, height: 720, fillerBytes: 4600 });

  const report = await scan(dir);
  assert.equal(report.groups.length, 1);
  assert.equal(report.groups[0].kind, "near");
  assert.equal(report.groups[0].members.length, 2);
  assert.match(report.groups[0].evidence, /same duration 20s and resolution 1280x720/);
});

test("a near group is rejected when the size ratio is too wide", async () => {
  const dir = await freshDir();
  await writeSyntheticVideo(join(dir, "tiny.mp4"), { duration: 30, width: 640, height: 480, fillerBytes: 100 });
  await writeSyntheticVideo(join(dir, "huge.mp4"), { duration: 30, width: 640, height: 480, fillerBytes: 9000 });

  const report = await scan(dir);
  assert.equal(report.groups.length, 0);
});

test("same duration with a different resolution lands in a duration cluster, not a group", async () => {
  const dir = await freshDir();
  await writeSyntheticVideo(join(dir, "hd.mp4"), { duration: 45, width: 1920, height: 1080, fillerBytes: 2000 });
  await writeSyntheticVideo(join(dir, "sd.mp4"), { duration: 45, width: 640, height: 360, fillerBytes: 900 });

  const report = await scan(dir);
  assert.equal(report.groups.length, 0);
  const cluster = report.durationClusters.find((entry) => entry.seconds === 45);
  assert.ok(cluster, "expected a 45s duration cluster");
  assert.equal(cluster.count, 2);
});

test("possibilities are graded and include non-grouped alternatives", async () => {
  const dir = await freshDir();
  await writeSyntheticVideo(join(dir, "a.mp4"), { duration: 30, width: 1920, height: 1080, fillerBytes: 2000 });
  await writeSyntheticVideo(join(dir, "b.mp4"), { duration: 30, width: 640, height: 360, fillerBytes: 900 });

  const report = await scan(dir);
  const entry = report.possibilities.find((item) => item.name === "a.mp4");
  assert.ok(entry, "expected possibilities for a.mp4");
  assert.equal(entry.inGroup, false);
  assert.equal(entry.candidates[0].name, "b.mp4");
  assert.equal(entry.candidates[0].grade, "possible");
  assert.ok(entry.candidates[0].reasons.some((reason) => reason.includes("duration")));
});

test("zero-byte files are listed as empty, never grouped together", async () => {
  const dir = await freshDir();
  await writeFile(join(dir, "empty-a.mp4"), Buffer.alloc(0));
  await writeFile(join(dir, "empty-b.mp4"), Buffer.alloc(0));

  const report = await scan(dir);
  assert.equal(report.groups.length, 0);
  assert.deepEqual(report.emptyFiles.sort(), ["empty-a.mp4", "empty-b.mp4"]);
});

test("a file with no parseable metadata is still listed but cannot group", async () => {
  const dir = await freshDir();
  await writeFile(join(dir, "broken.mp4"), Buffer.from("not a video at all"));

  const report = await scan(dir);
  assert.equal(report.count, 1);
  assert.equal(report.files[0].duration, null);
  assert.equal(report.groups.length, 0);
});
