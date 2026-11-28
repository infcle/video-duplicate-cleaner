// Probing cache and the classification job.
//
// Reading a container header is cheap per file but there are thousands of them,
// on drives that may be slow. The cache is keyed by name+size+mtime, so a file
// that was touched is re-read and everything else is instant on the next run.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { classify } from "./classify.mjs";
import { loadRules, matchContent } from "./content-rules.mjs";
import { listVideos, statePaths } from "./inventory.mjs";
import { probeVideo } from "./mp4.mjs";

const CACHE_NAME = "probe-cache.json";

function cachePath(root) {
  return join(statePaths(root).base, CACHE_NAME);
}

export async function loadProbeCache(root) {
  try {
    const parsed = JSON.parse(await readFile(cachePath(root), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export async function saveProbeCache(root, cache) {
  const base = statePaths(root).base;
  await mkdir(base, { recursive: true });
  await writeFile(cachePath(root), JSON.stringify(cache));
}

const keyOf = (file) => `${file.name}|${file.size}|${file.mtimeMs}`;

/**
 * Probes every video at the top level of the media root, reusing cached results
 * whose key still matches. Returns the classified entries.
 */
export async function classifyRoot(root, { onProgress = () => {}, overrides = {}, tags = {}, rules = null } = {}) {
  const videos = await listVideos(root);
  const cache = await loadProbeCache(root);
  const activeRules = rules ?? (await loadRules(root));

  let done = 0;
  let cacheHits = 0;
  let probed = 0;
  const entries = [];

  onProgress({ phase: "classify", done: 0, total: videos.length });

  for (const file of videos) {
    const key = keyOf(file);
    let probe = cache[key];
    if (probe !== undefined) {
      cacheHits += 1;
    } else {
      try {
        const result = await probeVideo(join(root, file.name));
        probe = {
          duration: typeof result.duration === "number" ? Math.round(result.duration * 10) / 10 : null,
          width: result.width,
          height: result.height,
        };
        probed += 1;
      } catch {
        probe = { duration: null, width: null, height: null };
      }
      cache[key] = probe;
    }

    const content = matchContent(file.name, activeRules);
    const classification = classify(file.name, probe, overrides[file.name] ?? null, content.category);
    entries.push({
      name: file.name,
      path: join(root, file.name),
      size: file.size,
      mtimeMs: file.mtimeMs,
      duration: probe.duration,
      width: probe.width,
      height: probe.height,
      classification,
      contentKeyword: content.keyword,
      tags: Array.isArray(tags[file.name]) ? tags[file.name] : [],
    });

    done += 1;
    if (done % 100 === 0) onProgress({ phase: "classify", done, total: videos.length });
  }

  // Drop keys that no longer describe a file on disk, so the cache cannot grow
  // without bound as files come and go.
  const liveKeys = new Set(videos.map(keyOf));
  for (const key of Object.keys(cache)) if (!liveKeys.has(key)) delete cache[key];

  await saveProbeCache(root, cache);
  onProgress({ phase: "classify", done: videos.length, total: videos.length });

  return { entries, cacheHits, probed };
}

/** Every tag in use, with how many files carry it, most used first. */
export function tagUniverse(tags) {
  const counts = new Map();
  for (const list of Object.values(tags)) {
    if (!Array.isArray(list)) continue;
    for (const tag of list) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** Normalises a tag: trimmed, collapsed spaces, lower case, bounded length. */
export function normaliseTag(value) {
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/\s+/g, " ").toLowerCase().slice(0, 40);
  return cleaned === "" ? null : cleaned;
}

export async function readClassifyState(root) {
  const path = statePaths(root).state;
  if (!existsSync(path)) return { overrides: {}, tags: {} };
  try {
    const state = JSON.parse(await readFile(path, "utf8"));
    return {
      overrides: state.classify?.overrides ?? {},
      tags: state.classify?.tags ?? {},
    };
  } catch {
    return { overrides: {}, tags: {} };
  }
}
