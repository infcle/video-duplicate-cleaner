// Duplicate analysis.
//
// Three criteria run over the same scan and feed one report:
//   1. identical   — size pre-filter, head+tail hash, then full SHA-256
//   2. likely      — same duration (within tolerance) and same resolution
//   3. duration    — duration clusters that do not depend on resolution at all
//
// Every file also gets a graded candidate list, so the report shows all the
// possibilities found rather than only the pairing the tool recommends.
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { listVideos } from "./inventory.mjs";
import { probeVideo } from "./mp4.mjs";

const DEFAULTS = {
  headTailBytes: 1024 * 1024,
  durationTolerance: 0.5,
  sizeRatioMax: 1.35,
  possibleSizeRatioMax: 3,
  clusterPairLimit: 8,
  hashConcurrency: 2,
  probeConcurrency: 8,
};

/** Runs `worker` over `items` with at most `limit` in flight, order preserved. */
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

async function hashFileAt(path, length) {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    if (size === 0) return null; // empty files are not duplicates of each other
    const hash = createHash("sha256");
    hash.update(`size:${size}`);
    const head = Buffer.alloc(Math.min(length, size));
    await handle.read(head, 0, head.length, 0);
    hash.update(head.subarray(0, Math.min(length, size)));
    if (size > length) {
      const tailStart = Math.max(length, size - length);
      const tail = Buffer.alloc(size - tailStart);
      await handle.read(tail, 0, tail.length, tailStart);
      hash.update(tail);
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

async function hashFileFull(path) {
  const handle = await open(path, "r");
  try {
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(4 * 1024 * 1024);
    let position = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

const round1 = (value) => (typeof value === "number" ? Math.round(value * 10) / 10 : null);

/**
 * Scans the media root and returns the full analysis. `onProgress` receives
 * `{ phase, done, total }` so a CLI can show movement on slow disks.
 */
export async function analyze(root, options = {}, onProgress = () => {}) {
  const config = { ...DEFAULTS, ...options };
  const startedAt = Date.now();

  onProgress({ phase: "scan", done: 0, total: 1 });
  const listed = await listVideos(root);
  const emptyFiles = listed.filter((file) => file.size === 0).map((file) => file.name);
  const files = [];

  onProgress({ phase: "probe", done: 0, total: listed.length });
  let probed = 0;
  await mapLimit(listed, config.probeConcurrency, async (file) => {
    const path = join(root, file.name);
    let meta = { duration: null, width: null, height: null };
    try {
      meta = await probeVideo(path);
    } catch {
      // unreadable right now: keep the file with no metadata
    }
    files.push({ ...file, duration: round1(meta.duration), width: meta.width, height: meta.height });
    probed += 1;
    if (probed % 25 === 0) onProgress({ phase: "probe", done: probed, total: listed.length });
  });
  files.sort((a, b) => a.name.localeCompare(b.name));

  // ---------------------------------------------------------------- identical
  const bySize = new Map();
  for (const file of files) {
    if (file.size === 0) continue;
    if (!bySize.has(file.size)) bySize.set(file.size, []);
    bySize.get(file.size).push(file);
  }
  const sizeCandidates = [...bySize.values()].filter((group) => group.length > 1).flat();

  if (sizeCandidates.length > 0) onProgress({ phase: "prefilter", done: 0, total: sizeCandidates.length });
  const byHeadTail = new Map();
  let prefiltered = 0;
  await mapLimit(sizeCandidates, config.hashConcurrency, async (file) => {
    let key = null;
    try {
      key = await hashFileAt(join(root, file.name), config.headTailBytes);
    } catch {
      key = null;
    }
    prefiltered += 1;
    if (prefiltered % 10 === 0) onProgress({ phase: "prefilter", done: prefiltered, total: sizeCandidates.length });
    if (key === null) return;
    if (!byHeadTail.has(key)) byHeadTail.set(key, []);
    byHeadTail.get(key).push(file);
  });

  const confirmSet = [...byHeadTail.values()].filter((group) => group.length > 1).flat();
  if (confirmSet.length > 0) onProgress({ phase: "confirm", done: 0, total: confirmSet.length });
  const shaOf = new Map();
  let confirmed = 0;
  await mapLimit(confirmSet, config.hashConcurrency, async (file) => {
    try {
      shaOf.set(file.name, await hashFileFull(join(root, file.name)));
    } catch {
      // leaves the file unconfirmed rather than guessing
    }
    confirmed += 1;
    if (confirmed % 2 === 0) onProgress({ phase: "confirm", done: confirmed, total: confirmSet.length });
  });

  const bySha = new Map();
  for (const [name, sha] of shaOf) {
    if (!bySha.has(sha)) bySha.set(sha, []);
    bySha.get(sha).push(name);
  }
  const identicalGroups = [...bySha.entries()]
    .filter(([, names]) => names.length > 1)
    .map(([sha256, names]) => ({ sha256, names: names.sort() }));

  const groupedNames = new Set(identicalGroups.flatMap((group) => group.names));
  const filesByName = new Map(files.map((file) => [file.name, file]));

  // ------------------------------------------------------------------- groups
  const groups = [];
  for (const group of identicalGroups) {
    groups.push({
      id: null,
      kind: "identical",
      confidence: "identical",
      sha256: group.sha256,
      evidence: `identical SHA-256 ${group.sha256.slice(0, 16)}…`,
      members: group.names.map((name) => decorate(filesByName.get(name), shaOf.get(name))),
    });
  }

  const nearBuckets = new Map();
  for (const file of files) {
    if (groupedNames.has(file.name)) continue;
    if (!(file.duration >= 1) || !file.width) continue;
    const key = `${Math.round(file.duration)}|${file.width}x${file.height}`;
    if (!nearBuckets.has(key)) nearBuckets.set(key, []);
    nearBuckets.get(key).push(file);
  }
  for (const [key, members] of nearBuckets) {
    if (members.length < 2) continue;
    const group = evaluateNear(key, members, config);
    if (group !== null) {
      groups.push(group);
      for (const member of members) groupedNames.add(member.name);
    }
  }

  // ----------------------------------------------------------- duration only
  // Groups every probeable file by rounded duration regardless of resolution,
  // which is the "same video, different size" case that a resolution filter
  // would silently drop.
  const durationBuckets = new Map();
  for (const file of files) {
    if (!(file.duration >= 1)) continue;
    const key = Math.round(file.duration);
    if (!durationBuckets.has(key)) durationBuckets.set(key, []);
    durationBuckets.get(key).push(file);
  }
  const durationClusters = [];
  for (const [seconds, members] of [...durationBuckets.entries()].sort((a, b) => a[0] - b[0])) {
    if (members.length < 2) continue;
    const sizes = members.map((file) => file.size);
    const largest = Math.max(...sizes);
    const smallest = Math.min(...sizes);
    durationClusters.push({
      seconds,
      count: members.length,
      expanded: members.length <= config.clusterPairLimit,
      sizeRatio: smallest > 0 ? Number((largest / smallest).toFixed(2)) : null,
      members: members.map((file) => decorate(file, shaOf.get(file.name))),
    });
  }

  // -------------------------------------------------------------- candidates
  const possibilities = buildPossibilities({ files, shaOf, groups, groupedNames, config });

  groups.sort((a, b) => totalBytes(b) - totalBytes(a));
  groups.forEach((group, index) => {
    group.id = `${group.kind === "identical" ? "same" : "near"}-${String(index + 1).padStart(3, "0")}`;
  });

  return {
    root,
    scannedAt: new Date().toISOString(),
    elapsedMs: Date.now() - startedAt,
    count: files.length,
    files: files.map((file) => decorate(file, shaOf.get(file.name))),
    groups,
    possibilities,
    durationClusters,
    emptyFiles,
    stats: {
      identicalGroups: groups.filter((group) => group.kind === "identical").length,
      nearGroups: groups.filter((group) => group.kind === "near").length,
      filesInGroups: groupedNames.size,
      emptyFiles: emptyFiles.length,
      redundantBytes: groups.reduce((sum, group) => sum + totalBytes(group) - largestMember(group).size, 0),
    },
  };
}

function decorate(file, sha256) {
  if (file === undefined) return { name: "?", size: null, mtimeMs: null, duration: null, width: null, height: null, sha256: sha256 ?? null };
  return {
    name: file.name,
    size: file.size,
    mtimeMs: file.mtimeMs,
    duration: file.duration,
    width: file.width,
    height: file.height,
    sha256: sha256 ?? null,
  };
}

const totalBytes = (group) => group.members.reduce((sum, member) => sum + (member.size ?? 0), 0);

/** The copy the tool suggests keeping: largest, then cleanest name, then oldest. */
export function largestMember(group) {
  return [...group.members].sort((a, b) => {
    if ((b.size ?? 0) !== (a.size ?? 0)) return (b.size ?? 0) - (a.size ?? 0);
    const clean = (name) => (/ \(\d+\)\.[^.]+$/.test(name) ? 1 : 0);
    if (clean(a.name) !== clean(b.name)) return clean(a.name) - clean(b.name);
    return (a.mtimeMs ?? 0) - (b.mtimeMs ?? 0);
  })[0];
}

function evaluateNear(key, members, config) {
  const durations = members.map((file) => file.duration);
  const durationDelta = Math.max(...durations) - Math.min(...durations);
  if (durationDelta > config.durationTolerance) return null;

  const sizes = members.map((file) => file.size);
  const ratio = Math.max(...sizes) / Math.max(1, Math.min(...sizes));
  if (ratio >= config.sizeRatioMax) return null;

  const [seconds, resolution] = key.split("|");
  return {
    id: null,
    kind: "near",
    confidence: "likely",
    sha256: null,
    evidence: `same duration ${seconds}s and resolution ${resolution}, sizes within ${ratio.toFixed(2)}x`,
    members: members.map((file) => decorate(file, null)),
  };
}

/**
 * Builds, for every file, the other files it could be a duplicate of, graded.
 * This is the "more than one possibility" view: a file may be identical to one
 * group, likely-equal to another, and merely same-duration with a third.
 */
function buildPossibilities({ files, shaOf, groups, groupedNames, config }) {
  const bySha = new Map();
  for (const [name, sha] of shaOf) {
    if (!bySha.has(sha)) bySha.set(sha, new Set());
    bySha.get(sha).add(name);
  }

  const byDuration = new Map();
  for (const file of files) {
    if (!(file.duration >= 1)) continue;
    const key = Math.round(file.duration);
    if (!byDuration.has(key)) byDuration.set(key, []);
    byDuration.get(key).push(file);
  }

  const out = [];
  for (const file of files) {
    const candidates = [];
    const seen = new Set();

    for (const name of bySha.get(shaOf.get(file.name)) ?? []) {
      if (name === file.name || seen.has(name)) continue;
      const other = files.find((entry) => entry.name === name);
      seen.add(name);
      candidates.push({ name, grade: "identical", size: other?.size ?? null, reasons: ["same SHA-256"] });
    }

    if (file.duration >= 1) {
      // Durations are bucketed by rounding, so a neighbour can sit in the
      // previous or next bucket; both are checked against the tolerance.
      const buckets = [Math.round(file.duration) - 1, Math.round(file.duration), Math.round(file.duration) + 1];
      const pool = buckets.flatMap((key) => byDuration.get(key) ?? []);
      for (const other of pool) {
        if (other.name === file.name || seen.has(other.name)) continue;
        if (!(other.duration >= 1)) continue;
        if (Math.abs(other.duration - file.duration) > config.durationTolerance) continue;
        const sameResolution = file.width === other.width && file.height === other.height;
        const ratio = Math.max(file.size, other.size) / Math.max(1, Math.min(file.size, other.size));
        if (sameResolution && ratio < config.sizeRatioMax) continue; // already a real group
        if (ratio >= config.possibleSizeRatioMax) continue;
        seen.add(other.name);
        candidates.push({
          name: other.name,
          grade: sameResolution ? "likely" : "possible",
          size: other.size,
          reasons: [
            `duration ±${Math.abs(other.duration - file.duration).toFixed(1)}s`,
            sameResolution ? `same resolution ${other.width}x${other.height}` : `resolution ${other.width}x${other.height} vs ${file.width}x${file.height}`,
            `size ratio ${ratio.toFixed(2)}x`,
          ],
        });
      }
    }

    if (candidates.length === 0) continue;
    out.push({
      name: file.name,
      inGroup: groupedNames.has(file.name),
      candidates: candidates.sort((a, b) => gradeRank(a.grade) - gradeRank(b.grade) || (b.size ?? 0) - (a.size ?? 0)),
    });
  }
  return out;
}

const gradeRank = (grade) => (grade === "identical" ? 0 : grade === "likely" ? 1 : 2);
