// Turns an analysis into review folders: every copy of a group is renamed into
// `<root>/.vdc/review/<groupId>/`, so the original and its duplicates sit side
// by side for a human decision. Renames only — no bytes are copied.
//
// State is kept in `<root>/.vdc/state.json` and is the single source of truth
// for the interface, so a restart loses nothing.
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { largestMember } from "./dedup.mjs";
import { statePaths } from "./inventory.mjs";

export const STATE_VERSION = 1;

export async function readState(root) {
  const paths = statePaths(root);
  try {
    const raw = await readFile(paths.state, "utf8");
    const state = JSON.parse(raw);
    if (state.version !== STATE_VERSION) return emptyState(root);
    return state;
  } catch {
    return emptyState(root);
  }
}

export async function writeState(root, state) {
  const paths = statePaths(root);
  await mkdir(paths.base, { recursive: true });
  await writeFile(paths.state, JSON.stringify(state, null, 2));
}

export function emptyState(root) {
  return { version: STATE_VERSION, root, groups: [], trash: [], updatedAt: new Date().toISOString() };
}

/**
 * Copies the analysis groups into state. Each member records where it lives
 * now (`location`: "root" | "review") so later operations never guess.
 */
export function stateFromAnalysis(analysis) {
  const groups = analysis.groups.map((group) => ({
    id: group.id,
    kind: group.kind,
    confidence: group.confidence,
    evidence: group.evidence,
    sha256: group.sha256,
    suggestion: largestMember(group).name,
    members: group.members.map((member) => ({
      name: member.name,
      size: member.size,
      mtimeMs: member.mtimeMs,
      duration: member.duration,
      width: member.width,
      height: member.height,
      location: "root",
    })),
  }));
  return { version: STATE_VERSION, groups, trash: [], updatedAt: new Date().toISOString() };
}

export function groupById(state, groupId) {
  return state.groups.find((group) => group.id === groupId) ?? null;
}

/** One member's path on disk, wherever it currently lives. */
export function memberPath(root, group, member) {
  const paths = statePaths(root);
  return member.location === "review" ? join(paths.review, group.id, member.name) : join(root, member.name);
}

export function trashPath(root, groupId, name) {
  return join(statePaths(root).trash, groupId, name);
}

/**
 * Renames every group member into its review folder and writes state.
 * Missing sources are recorded, never fabricated.
 */
export async function organize(root, analysis, { apply = false, onProgress = () => {} } = {}) {
  const paths = statePaths(root);
  // Carrying the classification over matters: organising again must not erase
  // the manual corrections and tags the user already made.
  const previous = await readState(root);
  const state = { ...stateFromAnalysis(analysis), root, ...(previous.classify ? { classify: previous.classify } : {}) };
  const moves = [];
  const missing = [];

  for (const group of state.groups) {
    for (const member of group.members) {
      const from = join(root, member.name);
      if (!existsSync(from)) {
        missing.push({ groupId: group.id, name: member.name });
        continue;
      }
      moves.push({ groupId: group.id, name: member.name, from, to: join(paths.review, group.id, member.name), member });
    }
  }

  if (!apply) return { plan: moves, missing, state, applied: 0 };

  onProgress({ phase: "move", done: 0, total: moves.length });
  let applied = 0;
  for (const move of moves) {
    await mkdir(join(paths.review, move.groupId), { recursive: true });
    await rename(move.from, move.to);
    move.member.location = "review";
    applied += 1;
    if (applied % 10 === 0) onProgress({ phase: "move", done: applied, total: moves.length });
  }

  onProgress({ phase: "move", done: moves.length, total: moves.length });
  await writeReviewNotes(root, state);
  await writeState(root, state);
  return { plan: moves, missing, state, applied };
}

/** A short human note per group, so the folder explains itself offline. */
export async function writeReviewNotes(root, state) {
  const paths = statePaths(root);
  for (const group of state.groups) {
    const directory = join(paths.review, group.id);
    if (!existsSync(directory)) continue;
    const lines = [
      `${group.id} — ${group.kind}`,
      "=".repeat(48),
      "",
      `Evidence: ${group.evidence}`,
      `Copies: ${group.members.length}`,
      "",
      group.kind === "identical"
        ? "These files are byte-for-byte identical."
        : "Same video, different encoding: compare them and keep the better one.",
      "",
      "Suggested: " + group.suggestion,
      "",
      ...group.members
        .slice()
        .sort((a, b) => (b.size ?? 0) - (a.size ?? 0))
        .map((member) => `  ${member.name}\n      ${formatMeta(member)}`),
    ];
    await writeFile(join(directory, "NOTES.txt"), lines.join("\n"));
  }
}

function formatMeta(member) {
  const parts = [];
  if (typeof member.size === "number") parts.push(`${(member.size / 1024 ** 2).toFixed(1)} MB`);
  if (typeof member.mtimeMs === "number") parts.push(new Date(member.mtimeMs).toISOString().slice(0, 10));
  if (member.duration) parts.push(`${Math.round(member.duration)}s`);
  if (member.width) parts.push(`${member.width}x${member.height}`);
  return parts.join(" · ");
}

/**
 * When a group is down to one copy, that copy belongs back in the media root:
 * keeping it in a review folder would hide a file that is no longer ambiguous.
 */
export async function settleGroup(root, state, group) {
  const paths = statePaths(root);
  if (group.members.length !== 1) return null;
  const member = group.members[0];
  const from = join(paths.review, group.id, member.name);
  const to = join(root, member.name);
  let moved = false;
  if (existsSync(from) && !existsSync(to)) {
    await rename(from, to);
    member.location = "root";
    moved = true;
  } else if (existsSync(to)) {
    member.location = "root";
  }
  state.groups = state.groups.filter((entry) => entry.id !== group.id);
  return { groupId: group.id, name: member.name, returned: moved };
}

// ---------------------------------------------------------------- exclusions

/**
 * Files the user marked as "not a duplicate". Remembered so a later scan does
 * not put them back into the same group: nothing is more annoying than deciding
 * the same question twice.
 *
 * Two kinds of record:
 *   - `files`:  one file, matched by name+size+mtime
 *   - `groups`: a whole group, matched by its sorted names or, for identical
 *               copies, by the SHA-256 they share, which survives a rename
 */
export function emptyExclusions() {
  return { files: [], groups: [] };
}

function namesKey(names) {
  return [...names].sort().join("\u0000");
}

export function groupNamesKey(group) {
  return namesKey(group.members.map((member) => member.name));
}

/** True when this group, or every one of its members, was already rejected. */
export function isExcludedGroup(group, exclusions) {
  if (exclusions === undefined || exclusions === null) return false;
  const groups = exclusions.groups ?? [];
  const files = exclusions.files ?? [];

  const key = groupNamesKey(group);
  if (groups.some((entry) => Array.isArray(entry.names) && namesKey(entry.names) === key)) return true;
  if (group.sha256 && groups.some((entry) => entry.sha256 === group.sha256)) return true;

  if (files.length === 0) return false;
  const excludedNames = new Set(files.map((entry) => entry.name));
  return group.members.length > 0 && group.members.every((member) => excludedNames.has(member.name));
}

/** Removes the rejected groups from an analysis without touching anything else. */
export function filterExcludedAnalysis(analysis, exclusions) {
  if (exclusions === undefined || exclusions === null) return analysis;
  const groups = (analysis.groups ?? []).filter((group) => !isExcludedGroup(group, exclusions));
  return { ...analysis, groups };
}

/** Records a whole group as rejected. */
export function excludeGroup(state, group) {
  state.excluded = state.excluded ?? emptyExclusions();
  state.excluded.groups.push({
    kind: group.kind,
    sha256: group.sha256 ?? null,
    names: group.members.map((member) => member.name).sort(),
    at: new Date().toISOString(),
  });
  return state.excluded;
}

/** Records a single file as rejected. */
export function excludeFile(state, member) {
  state.excluded = state.excluded ?? emptyExclusions();
  state.excluded.files.push({
    name: member.name,
    size: member.size ?? null,
    mtimeMs: member.mtimeMs ?? null,
    at: new Date().toISOString(),
  });
  return state.excluded;
}
