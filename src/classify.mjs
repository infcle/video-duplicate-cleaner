// Video classification.
//
// Every file is described on four independent axes derived from facts we can
// read (container metadata and the file name), never from guessing about
// content. A manual override, when present, wins over the automatic label on
// every axis it covers.
//
// The axes are kept separate on purpose: "1080p" is not a category the same way
// "portrait" is, and forcing them into one flat label loses the ability to ask
// "how many of my 1080p videos are portrait?".

export const AXES = ["content", "source", "resolution", "orientation", "length"];

export const AXIS_LABELS = {
  content: "Content",
  source: "Source",
  resolution: "Resolution",
  orientation: "Orientation",
  length: "Length",
};

/** Values each axis can take, in display order. `unknown` is always last. */
export const AXIS_VALUES = {
  // The `content` axis is filled in from the rule set at runtime, so only the
  // fallback value is fixed here.
  content: ["sin-categoria"],
  source: ["phone", "recorder", "channel", "telegram-id", "trimmed", "other", "unknown"],
  resolution: ["4K", "1440p", "1080p", "720p", "SD", "unknown"],
  orientation: ["landscape", "portrait", "square", "unknown"],
  length: ["clip", "short", "medium", "long", "unknown"],
};

export const LENGTH_RANGES = {
  clip: "under 1 min",
  short: "1–5 min",
  medium: "5–20 min",
  long: "over 20 min",
};

const PHONE_PATTERN = /^(IMG|VID|PXL|DSC|MOV|GOPR)_\d/i;
const RECORDER_PATTERN = /^video_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}/i;
const TELEGRAM_ID_PATTERN = /^\d{1,2}_\d{15,}\b/;
const CHANNEL_PATTERN = /(^|\s)@[A-Za-z0-9_]{3,}/;
const TRIM_PATTERN = /trim/i;

/**
 * Where the file most likely came from, judged only by its name. These patterns
 * are the ones messaging apps and phones actually produce; anything else is
 * honestly labelled `other` rather than forced into a bucket.
 */
export function sourceOf(name) {
  if (typeof name !== "string" || name === "") return "unknown";
  if (PHONE_PATTERN.test(name)) return "phone";
  if (RECORDER_PATTERN.test(name)) return "recorder";
  if (TELEGRAM_ID_PATTERN.test(name)) return "telegram-id";
  if (CHANNEL_PATTERN.test(name)) return "channel";
  if (TRIM_PATTERN.test(name)) return "trimmed";
  return "other";
}

/** Resolution tier, named by the short side — the number in "1080p".
 *  Using the short side makes landscape 1920x1080 and portrait 1080x1920 both
 *  report 1080p, which is what that video actually is. */
export function resolutionOf(width, height) {
  if (!(width > 0) || !(height > 0)) return "unknown";
  const shortSide = Math.min(width, height);
  if (shortSide >= 2160) return "4K";
  if (shortSide >= 1440) return "1440p";
  if (shortSide >= 1080) return "1080p";
  if (shortSide >= 720) return "720p";
  return "SD";
}

export function orientationOf(width, height) {
  if (!(width > 0) || !(height > 0)) return "unknown";
  const ratio = width / height;
  if (ratio > 1.05) return "landscape";
  if (ratio < 0.95) return "portrait";
  return "square";
}

export function lengthOf(duration) {
  if (!(duration >= 1)) return "unknown";
  if (duration < 60) return "clip";
  if (duration < 300) return "short";
  if (duration < 1200) return "medium";
  return "long";
}

/**
 * Classifies one file. `probe` carries `{ duration, width, height }` and may be
 * empty for a file whose header could not be read; the affected axes then read
 * `unknown` instead of inventing a value.
 */
export function classify(name, probe = {}, manual = null, contentCategory = null) {
  const automatic = {
    content: typeof contentCategory === "string" && contentCategory !== "" ? contentCategory : "sin-categoria",
    source: sourceOf(name),
    resolution: resolutionOf(probe.width, probe.height),
    orientation: orientationOf(probe.width, probe.height),
    length: lengthOf(probe.duration),
  };

  const axes = { ...automatic };
  if (manual !== null && typeof manual === "object") {
    for (const axis of AXES) {
      const value = manual[axis];
      if (typeof value === "string" && value.trim() !== "") axes[axis] = value.trim();
    }
  }

  const overridden = AXES.filter((axis) => axes[axis] !== automatic[axis]);
  return { axes, automatic, overridden };
}

/** Counts how many files fall on each value of an axis. */
export function tally(entries, axis) {
  const counts = new Map();
  for (const entry of entries) {
    const value = entry.classification.axes[axis] ?? "unknown";
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const order = AXIS_VALUES[axis] ?? [];
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => {
      const indexA = order.indexOf(a.value);
      const indexB = order.indexOf(b.value);
      if (indexA !== -1 && indexB !== -1) return indexA - indexB;
      if (indexA !== -1) return -1;
      if (indexB !== -1) return 1;
      return a.value.localeCompare(b.value);
    });
}
