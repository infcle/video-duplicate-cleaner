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
import { writeReviewNotes, writeState } from "./organize.mjs";

const LEGACY_DIR = "_duplicados";
const LEGACY_MANIFEST = "restructure-manifest.json";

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
      members.push({
        name: member.name,
        size: member.size ?? null,
        mtimeMs: member.mtimeMs ?? null,
        duration: member.duration ?? null,
        width: member.width ?? null,
        height: member.height ?? null,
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
      evidence: legacyGroup.evidence ?? "",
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
