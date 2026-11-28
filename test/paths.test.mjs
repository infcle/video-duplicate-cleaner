import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { UnsafePathError, isInside, resolveInside, resolveInsideReal } from "../src/paths.mjs";

let root;
let outside;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "vdc-root-"));
  outside = await mkdtemp(join(tmpdir(), "vdc-outside-"));
  await writeFile(join(outside, "secret.txt"), "private");
});

after(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("a plain relative path resolves inside the root", () => {
  const target = resolveInside(root, "video.mp4");
  assert.equal(isInside(root, target), true);
});

test("a parent traversal is refused", () => {
  assert.throws(() => resolveInside(root, "../escape.mp4"), UnsafePathError);
});

test("a nested traversal that escapes is refused", () => {
  assert.throws(() => resolveInside(root, "sub/../../escape.mp4"), UnsafePathError);
});

test("an absolute path is refused", () => {
  assert.throws(() => resolveInside(root, "/etc/passwd"), UnsafePathError);
});

test("an empty path is refused", () => {
  assert.throws(() => resolveInside(root, ""), UnsafePathError);
});

test("the root itself counts as inside", () => {
  assert.equal(isInside(root, root), true);
});

test("a symlink pointing outside is refused when checked as a real path", async () => {
  const link = join(root, "link.mp4");
  try {
    await symlink(join(outside, "secret.txt"), link);
  } catch {
    return; // the platform does not allow creating the link; nothing to assert
  }
  await assert.rejects(() => resolveInsideReal(root, "link.mp4"), UnsafePathError);
});
