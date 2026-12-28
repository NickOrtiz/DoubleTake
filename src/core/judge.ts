import type { Comparison } from "./compare.ts";
import type { Metrics, Outcome, Shot } from "./schema.ts";

const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;
type Verdict = { outcome: Outcome; reason: string; slight: boolean };
const NOT_FOUND = [404, 410];

/** Decides what can be said when a screenshot is missing. Returns null when both exist. */
export function judgeMissing(before: Pick<Shot, "problem" | "httpStatus">, after: Pick<Shot, "problem" | "httpStatus">): Verdict | null {
  const gone = (s: typeof before) => s.problem !== null && NOT_FOUND.includes(s.httpStatus ?? 0);
  if (!before.problem && !after.problem) return null;
  if (!before.problem && gone(after)) return { outcome: "only-before", reason: `This page worked before. Now it is missing. ${after.problem}.`, slight: false };
  if (!after.problem && gone(before)) return { outcome: "only-after", reason: "This page did not exist before, so there is nothing to compare it with.", slight: false };
  const parts = [before.problem && `Before: ${before.problem}.`, after.problem && `After: ${after.problem}.`].filter(Boolean);
  return { outcome: "failed", reason: parts.join(" "), slight: false };
}

function describe(m: Metrics): string {
  const parts: string[] = [];
  if (m.before.width !== m.after.width) parts.push(`The page is now ${m.after.width} pixels wide. It was ${m.before.width}`);
  if (m.before.height !== m.after.height) parts.push(`The page is ${plural(Math.abs(m.after.height - m.before.height), "pixel")} ${m.after.height > m.before.height ? "taller" : "shorter"}`);
  if (m.changedPixels) parts.push(`${plural(m.changedPixels, "pixel")} differ${m.changedPixels === 1 ? "s" : ""}`);
  if (!parts.length) parts.push("Content was added and removed");
  return `${parts.join(". ")}.`;
}

/**
 * Chromium draws some scaled photos in one of two almost equal ways, at random. Such a difference covers many
 * pixels, but nearly all of them are too faint to see. It needs more visits before anyone can call it a change.
 */
export const isFaint = (m: Metrics) => m.changedPixels > 0 && !m.addedRows && !m.removedRows && m.before.width === m.after.width && m.visiblePixels * 100 < m.changedPixels;

/**
 * matchedLater: the after version looked exactly like the before picture on another visit.
 * repeats: whether each side looked identical on a second visit. null when that visit failed.
 * It is only needed when the two sides differ.
 */
export function judge(c: Comparison, settled: boolean, repeats: { before: boolean | null; after: boolean | null } | null, matchedLater = false): Verdict {
  if (c.identical) {
    if (!settled) return { outcome: "unsteady", reason: "The two pictures match, but the page did not stop moving. Check it by hand.", slight: false };
    return { outcome: "unchanged", reason: "No difference in any pixel.", slight: false };
  }
  const what = describe(c.metrics);
  if (!settled) return { outcome: "unsteady", reason: `${what} The page did not stop moving, so this may not be a real change.`, slight: false };
  if (!repeats || repeats.before === null || repeats.after === null) return { outcome: "unsteady", reason: `${what} A second visit failed, so this change is not confirmed.`, slight: false };
  const moving = [!repeats.before && "before", !repeats.after && "after"].filter(Boolean);
  if (moving.length) return { outcome: "unsteady", reason: `${what} The ${moving.join(" and ")} version also looks different on a second visit, so this may not be a real change.`, slight: false };
  if (matchedLater) return { outcome: "unsteady", reason: `${what} On another visit, the after version looked exactly like the before picture, so this is probably not a real change.`, slight: false };
  const m = c.metrics;
  const slight = m.visiblePixels === 0 && !m.addedRows && !m.removedRows && m.before.width === m.after.width;
  return { outcome: "changed", reason: slight ? `${what} The difference is too small to see easily.` : what, slight };
}
