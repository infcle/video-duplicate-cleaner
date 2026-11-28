import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import {
  DEFAULT_RULES,
  UNCATEGORISED,
  loadRules,
  matchContent,
  normaliseForMatch,
  patternMatches,
  saveRules,
} from "../src/content-rules.mjs";

const dirs = [];
async function freshRoot() {
  const dir = await mkdtemp(join(tmpdir(), "vdc-rules-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop(), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("names are normalised: accent-free, lowercase, punctuation collapsed", () => {
  assert.equal(normaliseForMatch("  Trío_Casero (HD).mp4 "), "trio casero hd mp4");
  assert.equal(normaliseForMatch("Trios"), "trios");
});

test("patterns match whole words only", () => {
  assert.equal(patternMatches("clip anal hd", "anal"), true);
  assert.equal(patternMatches("analogico total", "anal"), false);
  assert.equal(patternMatches("sexmex video", "sexmex"), true);
});

test("the default rules recognise the expected categories", () => {
  assert.equal(matchContent("SexMex - escena completa.mp4").category, "sexmex");
  assert.equal(matchContent("casero con la vecina.mp4").category, "caseros");
  assert.equal(matchContent("trío increíble.mp4").category, "trios");
  assert.equal(matchContent("Brazzers escena HD.mp4").category, "produccion");
});

test("an accent in the file name still matches the plain keyword", () => {
  assert.equal(matchContent("TRÍO increíble.mp4").category, "trios");
});

test("a date stamp does not trigger a keyword", () => {
  // "18" used to be a teen keyword and matched every video_2026-11-18_... name.
  assert.equal(matchContent("video_2026-11-18_12-54-00.mp4").category, UNCATEGORISED);
});

test("a file with no matching keyword is uncategorised, not guessed", () => {
  const result = matchContent("video_2026-11-18_12-54-00.mp4");
  assert.equal(result.category, UNCATEGORISED);
  assert.equal(result.keyword, null);
});

test("the first matching rule wins", () => {
  // "caseros" appears after "sexmex" in the defaults, so a name with both
  // resolves to the more specific studio.
  assert.equal(matchContent("SexMex caseros.mp4").category, "sexmex");
});

test("rules round-trip through the folder and fall back to defaults", async () => {
  const root = await freshRoot();
  assert.deepEqual(await loadRules(root), DEFAULT_RULES);

  await saveRules(root, [{ category: "propio", patterns: ["mipropio"] }]);
  const loaded = await loadRules(root);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].category, "propio");
  assert.equal(matchContent("mipropio clip.mp4", loaded).category, "propio");
});

test("saving drops rules with no keywords or no name", async () => {
  const root = await freshRoot();
  const saved = await saveRules(root, [
    { category: "valido", patterns: ["x"] },
    { category: "", patterns: ["y"] },
    { category: "sin palabras", patterns: [] },
  ]);
  assert.deepEqual(saved, [{ category: "valido", patterns: ["x"] }]);
});
