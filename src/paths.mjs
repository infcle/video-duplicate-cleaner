// Path containment. Every filesystem operation the tool performs for a client
// request goes through `resolveInside`, so a crafted relative path can never
// reach outside the media root the user chose.
import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export class UnsafePathError extends Error {
  constructor(relativePath, root) {
    super(`refusing path outside the media root: ${relativePath} (root: ${root})`);
    this.name = "UnsafePathError";
    this.code = "UNSAFE_PATH";
  }
}

/** True when `target` is the root itself or lives underneath it. */
export function isInside(root, target) {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Joins a client-supplied relative path onto the root and refuses anything that
 * escapes it. Absolute paths and `..` segments never reach the filesystem.
 */
export function resolveInside(root, relativePath) {
  if (typeof relativePath !== "string" || relativePath.length === 0) {
    throw new UnsafePathError(String(relativePath), root);
  }
  if (isAbsolute(relativePath)) throw new UnsafePathError(relativePath, root);
  const target = resolve(join(root, relativePath));
  if (!isInside(root, target)) throw new UnsafePathError(relativePath, root);
  return target;
}

/**
 * Resolves symlinks before deciding containment. A link inside the root that
 * points outside it is still a way out, so the real path decides.
 */
export async function resolveInsideReal(root, relativePath) {
  const target = resolveInside(root, relativePath);
  let realTarget;
  try {
    realTarget = await realpath(target);
  } catch (error) {
    if (error.code === "ENOENT") return target; // nothing to follow yet
    throw error;
  }
  const realRoot = await realpath(root);
  if (!isInside(realRoot, realTarget)) throw new UnsafePathError(relativePath, root);
  return realTarget;
}

/** Splits a relative path into its segments, rejecting empty and dot segments. */
export function segmentsOf(relativePath) {
  return relativePath.split("/").filter((segment) => segment !== "" && segment !== "." && segment !== "..");
}

export { sep };
