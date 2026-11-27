import assert from "node:assert/strict";
import { test } from "node:test";
import { classify, lengthOf, orientationOf, resolutionOf, sourceOf, tally } from "../src/classify.mjs";
import { normaliseTag, tagUniverse } from "../src/classify-job.mjs";

test("phone, recorder, channel and telegram ids are recognised by name", () => {
  assert.equal(sourceOf("IMG_0792.MP4"), "phone");
  assert.equal(sourceOf("VID_20261108_002810.mp4"), "phone");
  assert.equal(sourceOf("video_2026-11-18_12-54-00.mp4"), "recorder");
  assert.equal(sourceOf("1_4956538266997229292.mp4"), "telegram-id");
  assert.equal(sourceOf("! Двач @dvachannel @rand2ch.mp4"), "channel");
  assert.equal(sourceOf("00bb538a46 - Trim.mp4"), "trimmed");
  assert.equal(sourceOf("random clip.mp4"), "other");
  assert.equal(sourceOf(""), "unknown");
});

test("resolution follows the larger dimension so portrait stays honest", () => {
  assert.equal(resolutionOf(1920, 1080), "1080p");
  assert.equal(resolutionOf(1080, 1920), "1080p");
  assert.equal(resolutionOf(3840, 2160), "4K");
  assert.equal(resolutionOf(640, 360), "SD");
  assert.equal(resolutionOf(null, null), "unknown");
});

test("orientation distinguishes landscape, portrait and square", () => {
  assert.equal(orientationOf(1920, 1080), "landscape");
  assert.equal(orientationOf(1080, 1920), "portrait");
  assert.equal(orientationOf(1080, 1080), "square");
  assert.equal(orientationOf(0, 0), "unknown");
});

test("length buckets follow the documented ranges", () => {
  assert.equal(lengthOf(30), "clip");
  assert.equal(lengthOf(120), "short");
  assert.equal(lengthOf(600), "medium");
  assert.equal(lengthOf(1800), "long");
  assert.equal(lengthOf(0), "unknown");
});

test("a file with no metadata is classified unknown rather than guessed", () => {
  const result = classify("clip.mp4", {});
  assert.equal(result.axes.resolution, "unknown");
  assert.equal(result.axes.orientation, "unknown");
  assert.equal(result.axes.length, "unknown");
  assert.equal(result.axes.source, "other");
  assert.deepEqual(result.overridden, []);
});

test("a manual value wins over the automatic one and is reported", () => {
  const probe = { duration: 30, width: 1920, height: 1080 };
  const automatic = classify("clip.mp4", probe);
  assert.equal(automatic.axes.length, "clip");

  const manual = classify("clip.mp4", probe, { length: "long" });
  assert.equal(manual.axes.length, "long");
  assert.equal(manual.automatic.length, "clip", "the automatic value is kept for reference");
  assert.deepEqual(manual.overridden, ["length"]);
});

test("an empty manual value does not erase the automatic one", () => {
  const probe = { duration: 30, width: 1920, height: 1080 };
  const result = classify("clip.mp4", probe, { length: "   " });
  assert.equal(result.axes.length, "clip");
  assert.deepEqual(result.overridden, []);
});

test("tally counts per axis in display order", () => {
  const entries = [
    { classification: { axes: { resolution: "1080p" } } },
    { classification: { axes: { resolution: "720p" } } },
    { classification: { axes: { resolution: "1080p" } } },
  ];
  assert.deepEqual(tally(entries, "resolution"), [
    { value: "1080p", count: 2 },
    { value: "720p", count: 1 },
  ]);
});

test("tags are normalised and never empty", () => {
  assert.equal(normaliseTag("  My   Tag  "), "my tag");
  assert.equal(normaliseTag("   "), null);
  assert.equal(normaliseTag(42), null);
  assert.equal(normaliseTag("x".repeat(80)).length, 40);
});

test("the tag universe counts usage, most used first", () => {
  const universe = tagUniverse({ a: ["keep", "best"], b: ["keep"], c: [] });
  assert.deepEqual(universe, [
    { tag: "keep", count: 2 },
    { tag: "best", count: 1 },
  ]);
});
