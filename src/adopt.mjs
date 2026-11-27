// Adopts a review layout produced by the earlier standalone scripts
// (`<root>/_duplicados/restructure-manifest.json`) into the tool's own state, so
// work already organised is not thrown away and has to be redone.
//
// Only files listed in that manifest are touched. Quarantine folders and stray
// documents are left exactly where they are.
import { existsSync } from "node:fs";
import { mkdir, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { statePaths } from "./inventory.mjs";
import { probeVideo } from "./mp4.mjs";
import { writeReviewNotes, writeState } from "./organize.mjs";

const LEGACY_DIR = "_duplicados";
const LEGACY_MANIFEST = "restructure-manifest.json";

const secs = (value) => {
  if (!(value >= 1)) return null;
  const total = Math.round(value);
  return `${Math.floor(total / 60)}m${String(total % 60).padStart(2, "0")}s`;
};

/**
 * A legacy evidence sentence is only trusted when it does not contain the holes
 * an older writer could leave (`undefined`, a bare `?`). When it is broken and
 * the members still carry metadata, the sentence is rebuilt from them instead of
 * propagating the defect into the new state.
 */
function resolveEvidence(legacyGroup, members, isIdentical) {
  const legacy = typeof legacyGroup.evidence === "string" ? legacyGroup.evidence : "";
  const broken = legacy === "" || /undefined|\b\?\b/.test(legacy);
  if (!broken) return legacy;

  if (isIdentical && legacyGroup.sha256) return `identical SHA-256 ${legacyGroup.sha256.slice(0, 16)}…`;

  const durations = members.map((member) => member.duration).filter((value) => typeof value === "number" && value >= 1);
  const withDims = members.find((member) => member.width && member.height);
  if (durations.length === 0 || withDims === undefined) return legacy;

  const sorted = durations.slice().sort((a, b) => a - b);
  const representative = sorted[Math.floor(sorted.length / 2)];
  const sizes = members.map((member) => member.size ?? 0).filter((size) => size > 0);
  const ratio = sizes.length > 0 ? Math.max(...sizes) / Math.min(...sizes) : null;
  return (
    `same duration ~${secs(representative)} and resolution ${withDims.width}x${withDims.height}` +
    (ratio === null ? "" : `, sizes within ${ratio.toFixed(2)}x`)
  );
}

export function legacyManifestPath(root) {
  return join(root, LEGACY_DIR, LEGACY_MANIFEST);
}

export function hasLegacyLayout(root) {
  return existsSync(legacyManifestPath(root));
}

/**
 * Converts the legacy groups into state and, when applying, renames each file
 * from the old review folder into the new one.
 */
export async function adoptLegacy(root, { apply = false } = {}) {
  const manifest = JSON.parse(await readFile(legacyManifestPath(root), "utf8"));
  const paths = statePaths(root);
  const legacyRoot = join(root, LEGACY_DIR);

  const groups = [];
  const moves = [];
  const skipped = [];
  let identical = 0;
  let near = 0;

  for (const legacyGroup of manifest.groups ?? []) {
    const members = [];
    for (const member of legacyGroup.members ?? []) {
      const from = join(legacyRoot, legacyGroup.id, member.name);
      if (!existsSync(from)) {
        skipped.push({ groupId: legacyGroup.id, name: member.name, reason: "missing" });
        continue;
      }
      // A legacy manifest is not guaranteed to carry duration and resolution:
      // an older writer could drop them. Reading the header here keeps the
      // adopted state honest instead of inheriting a hole.
      let duration = member.duration ?? null;
      let width = member.width ?? null;
      let height = member.height ?? null;
      if (duration === null || width === null) {
        try {
          const probe = await probeVideo(from);
          duration = duration ?? (typeof probe.duration === "number" ? Math.round(probe.duration * 10) / 10 : null);
          width = width ?? probe.width;
          height = height ?? probe.height;
        } catch {
          // unreadable: leave it unknown rather than inventing numbers
        }
      }
      members.push({
        name: member.name,
        size: member.size ?? null,
        mtimeMs: member.mtimeMs ?? null,
        duration,
        width,
        height,
        location: "review",
        _from: from,
      });
    }

    // A group that lost copies is no longer a duplicate group.
    if (members.length < 2) {
      for (const member of members) skipped.push({ groupId: legacyGroup.id, name: member.name, reason: "group-dissolved" });
      continue;
    }

    const isIdentical = legacyGroup.kind === "exacto" || legacyGroup.kind === "identical";
    const id = isIdentical ? `same-${String(++identical).padStart(3, "0")}` : `near-${String(++near).padStart(3, "0")}`;

    const suggestedMember = members.find((member) => member.name === legacyGroup.suggestion) ??
      members.slice().sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0];

    groups.push({
      id,
      kind: isIdentical ? "identical" : "near",
      confidence: isIdentical ? "identical" : "likely",
      evidence: resolveEvidence(legacyGroup, members, isIdentical),
      sha256: legacyGroup.sha256 ?? null,
      suggestion: suggestedMember?.name ?? members[0].name,
      legacyId: legacyGroup.id,
      members: members.map(({ _from, ...rest }) => rest),
    });

    for (const member of members) {
      moves.push({ groupId: id, legacyId: legacyGroup.id, name: member.name, from: member._from, to: join(paths.review, id, member.name) });
    }
  }

  const state = { version: 1, root, groups, trash: [], updatedAt: new Date().toISOString(), adoptedFrom: legacyManifestPath(root) };

  if (!apply) return { state, moves, skipped, applied: 0 };

  let applied = 0;
  for (const move of moves) {
    await mkdir(join(paths.review, move.groupId), { recursive: true });
    await rename(move.from, move.to);
    applied += 1;
  }
  await writeReviewNotes(root, state);
  await writeState(root, state);
  return { state, moves, skipped, applied };
}
