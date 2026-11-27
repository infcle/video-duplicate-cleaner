// User-level configuration: the folders this tool has worked on before.
//
// Kept outside the media root on purpose — the history belongs to the person
// using the tool, not to the drive being cleaned.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const MAX_RECENT = 12;

export function configDir() {
  // Overridable so a test run never writes into the real user profile.
  return process.env.VDC_CONFIG_DIR ?? join(homedir(), ".vdc");
}

export function configPath() {
  return join(configDir(), "config.json");
}

export async function readConfig() {
  try {
    const raw = await readFile(configPath(), "utf8");
    const parsed = JSON.parse(raw);
    return {
      recentRoots: Array.isArray(parsed.recentRoots) ? parsed.recentRoots.filter((entry) => typeof entry === "string") : [],
    };
  } catch {
    return { recentRoots: [] };
  }
}

export async function writeConfig(config) {
  await mkdir(configDir(), { recursive: true });
  await writeFile(configPath(), JSON.stringify({ recentRoots: config.recentRoots.slice(0, MAX_RECENT) }, null, 2));
}

/** Records a folder as recently used, most recent first, without duplicates. */
export async function rememberRoot(root) {
  const config = await readConfig();
  const next = [root, ...config.recentRoots.filter((entry) => entry !== root)].slice(0, MAX_RECENT);
  await writeConfig({ recentRoots: next });
  return next;
}

/**
 * Starting points for the picker: the home directory and, on Windows, the drive
 * letters that actually exist. Nothing is scanned until the user asks.
 */
export function startingPoints() {
  const points = [{ label: "Home", path: homedir() }];
  if (process.platform === "win32") {
    for (let code = 65; code <= 90; code += 1) {
      const drive = `${String.fromCharCode(code)}:\\`;
      if (existsSync(drive)) points.push({ label: `Drive ${String.fromCharCode(code)}:`, path: drive });
    }
  } else {
    points.push({ label: "Root", path: "/" });
  }
  return points;
}
