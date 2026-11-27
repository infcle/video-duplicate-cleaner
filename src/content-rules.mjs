// Content classification by keyword rules.
//
// This axis answers "what kind of video is this", using the words that actually
// appear in the file name: studio names, niches, language markers. It is a rule
// set, not a model — every decision can be traced to a keyword, and the user can
// replace the rules with their own without touching code.
//
// Rules ship with sensible defaults and live in `<root>/.vdc/content-rules.json`
// once edited, so the same rule set applies to every folder that copies it.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { statePaths } from "./inventory.mjs";

export const UNCATEGORISED = "sin-categoria";

/**
 * Ordered: the first rule that matches wins, so the most specific names come
 * first. `patterns` are matched case-insensitively on the normalised file name.
 */
export const DEFAULT_RULES = [
  {
    category: "sexmex",
    patterns: ["sexmex", "sex mex", "sexmexx"],
  },
  {
    category: "produccion",
    patterns: [
      "pornolabs",
      "brazzers",
      "realitykings",
      "bangbros",
      "naughtyamerica",
      "naughty america",
      "mofos",
      "blacked",
      "vixen",
      "tushy",
      "digitalplayground",
      "digital playground",
      "evil angel",
      "reality",
      "produccion",
      "hd premium",
      "4k porn",
    ],
  },
  {
    category: "caseros",
    patterns: ["casero", "casera", "caseros", "amateur", "amateurs", "自制", "soho", "real house"],
  },
  {
    category: "trios",
    patterns: ["trio", "trios", "threesome", "3some", "3 way", "3way", "orgia", "orgy", "gangbang"],
  },
  {
    category: "lesbianas",
    patterns: ["lesbiana", "lesbianas", "lesbico", "lesbian", "lesbos", "squirt"],
  },
  {
    category: "gay",
    patterns: ["gay", "gays", "hombre con hombre"],
  },
  {
    category: "trans",
    patterns: ["trans", "transsexual", "transexual", "shemale"],
  },
  {
    category: "anal",
    patterns: ["anal", "anales", "ass"],
  },
  {
    category: "oral",
    patterns: ["oral", "blowjob", "mamada", "mamando", "deepthroat", "garganta"],
  },
  {
    category: "latina",
    patterns: ["latina", "latinas", "latino", "colombiana", "mexicana", "argentina", "venezolana", "brasilena"],
  },
  {
    category: "milf",
    patterns: ["milf", "madura", "maduras", "mature"],
  },
  {
    category: "teen",
    // A bare "18" is deliberately absent: it would match every date stamp such
    // as video_2026-11-18_..., which is a false positive on most file names.
    patterns: ["teen", "joven", "jovencita", "18 anos", "18yo", "18 yo"],
  },
  {
    category: "pov",
    patterns: ["pov", "primera persona"],
  },
  {
    category: "solo",
    patterns: ["solo", "sola", "masturb", "dedo"],
  },
];

/** Lowercase, accent-free, punctuation collapsed to single spaces. */
export function normaliseForMatch(value) {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip combining accents
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A pattern matches as a whole word sequence, so "anal" does not fire on
 * "analogico" and "ts " does not match every "ts". Non-Latin patterns fall back
 * to a substring test, because word boundaries are meaningless there.
 */
export function patternMatches(haystack, pattern) {
  const normalised = normaliseForMatch(pattern);
  if (normalised === "") return false;
  if (!/^[a-z0-9 ]+$/.test(normalised)) return normaliseForMatch(haystack).includes(normalised);
  const boundary = new RegExp(`(^| )${escapeRegex(normalised)}( |$)`);
  return boundary.test(haystack);
}

/**
 * Returns `{ category, keyword }` for the first rule that matches, or
 * `{ category: UNCATEGORISED, keyword: null }` when nothing does.
 */
export function matchContent(name, rules = DEFAULT_RULES) {
  const haystack = normaliseForMatch(name);
  if (haystack === "") return { category: UNCATEGORISED, keyword: null };
  for (const rule of rules) {
    for (const pattern of rule.patterns ?? []) {
      if (patternMatches(haystack, pattern)) return { category: rule.category, keyword: normaliseForMatch(pattern) };
    }
  }
  return { category: UNCATEGORISED, keyword: null };
}

export function rulesPath(root) {
  return join(statePaths(root).base, "content-rules.json");
}

/** User rules if they exist, otherwise the shipped defaults. */
export async function loadRules(root) {
  try {
    const parsed = JSON.parse(await readFile(rulesPath(root), "utf8"));
    if (!Array.isArray(parsed.rules)) return DEFAULT_RULES;
    const cleaned = parsed.rules
      .filter((rule) => typeof rule?.category === "string" && rule.category.trim() !== "")
      .map((rule) => ({
        category: rule.category.trim().slice(0, 40),
        patterns: Array.isArray(rule.patterns)
          ? rule.patterns.filter((pattern) => typeof pattern === "string" && pattern.trim() !== "").map((pattern) => pattern.trim())
          : [],
      }))
      .filter((rule) => rule.patterns.length > 0);
    return cleaned.length > 0 ? cleaned : DEFAULT_RULES;
  } catch {
    return DEFAULT_RULES;
  }
}

export async function saveRules(root, rules) {
  const base = statePaths(root).base;
  await mkdir(base, { recursive: true });
  const cleaned = rules
    .filter((rule) => typeof rule?.category === "string" && rule.category.trim() !== "")
    .map((rule) => ({
      category: rule.category.trim().slice(0, 40),
      patterns: (Array.isArray(rule.patterns) ? rule.patterns : [])
        .filter((pattern) => typeof pattern === "string" && pattern.trim() !== "")
        .map((pattern) => pattern.trim()),
    }))
    .filter((rule) => rule.patterns.length > 0);
  await writeFile(rulesPath(root), JSON.stringify({ rules: cleaned }, null, 2));
  return cleaned;
}

export async function hasCustomRules(root) {
  return existsSync(rulesPath(root));
}
