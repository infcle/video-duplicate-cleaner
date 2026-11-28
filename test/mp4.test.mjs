import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { probeVideo } from "../src/mp4.mjs";
import { writeSyntheticVideo, writeZeroDurationVideo } from "./fixtures.mjs";

let dir;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "vdc-mp4-"));
});

after(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("reads duration from mvhd and size from tkhd", async () => {
  const path = join(dir, "a.mp4");
  await writeSyntheticVideo(path, { duration: 12.5, width: 1920, height: 1080 });
  const probe = await probeVideo(path);
  assert.equal(probe.parseable, true);
  assert.equal(probe.duration, 12.5);
  assert.equal(probe.width, 1920);
  assert.equal(probe.height, 1080);
});

test("reads a second file with its own values", async () => {
  const path = join(dir, "b.mp4");
  await writeSyntheticVideo(path, { duration: 3, width: 640, height: 360 });
  const probe = await probeVideo(path);
  assert.equal(probe.duration, 3);
  assert.equal(probe.width, 640);
  assert.equal(probe.height, 360);
});

test("reports zero duration without inventing a value", async () => {
  const path = join(dir, "zero.mp4");
  await writeZeroDurationVideo(path);
  const probe = await probeVideo(path);
  assert.equal(probe.duration, 0);
  assert.equal(probe.width, 640);
});

test("a file that is not a container is reported as not parseable", async () => {
  const path = join(dir, "garbage.mp4");
  await writeFile(path, Buffer.from("this is definitely not an mp4 file"));
  const probe = await probeVideo(path);
  assert.equal(probe.parseable, false);
  assert.equal(probe.duration, null);
});
