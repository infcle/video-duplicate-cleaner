// Media root layout and file inventory.
//
// Everything the tool keeps lives in `<root>/.vdc/` so it can be deleted in one
// action and never pollutes the media folder itself.
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

export const STATE_DIR = ".vdc";
export const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi"]);

export function statePaths(root) {
  const base = join(root, STATE_DIR);
  return {
    base,
    state: join(base, "state.json"),
    review: join(base, "review"),
    trash: join(base, "trash"),
  };
}

export function isVideoName(name) {
  const dot = name.lastIndexOf(".");
  if (dot === -1) return false;
  return VIDEO_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

/**
 * Lists the regular video files at the top level of the media root. The state
 * directory and anything else are skipped, so a rescan never picks up the
 * tool's own review copies as new candidates.
 */
export async function listVideos(root, { extensions = VIDEO_EXTENSIONS } = {}) {
  const entries = await readdir(root, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name === STATE_DIR) continue;
    const dot = entry.name.lastIndexOf(".");
    const extension = dot === -1 ? "" : entry.name.slice(dot).toLowerCase();
    if (!extensions.has(extension)) continue;
    try {
      const info = await stat(join(root, entry.name));
      files.push({ name: entry.name, size: info.size, mtimeMs: Math.round(info.mtimeMs) });
    } catch {
      // A file can vanish between readdir and stat (a downloader is writing).
      // Skipping it keeps one race from aborting a whole scan.
    }
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  return files;
}

/** Reads up to `length` bytes at `position`; shorter only at end of file. */
export async function readRange(path, position, length) {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}
