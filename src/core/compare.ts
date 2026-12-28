import pixelmatch from "pixelmatch";
import { type Alignment, type Image, alignRows, straightRows } from "./align.ts";
import type { Metrics, Region } from "./schema.ts";

/** pixelmatch's color distance. A difference below it is hard to see, so it is reported as slight. */
export const VISIBLE_THRESHOLD = 0.1;
/** Changed rows closer together than this belong to one region. */
const JOIN_WITHIN = 48;
const PADDING = 24;

export interface Comparison { identical: boolean; metrics: Metrics; regions: Region[]; diff: Image }

function differingPixels(a: Image, b: Image, rows: Alignment, width: number) {
  const perRow = new Int32Array(rows.before.length);
  let total = 0;
  for (let r = 0; r < perRow.length; r++) {
    const [x, y] = [rows.before[r]!, rows.after[r]!];
    if (x < 0 || y < 0) continue;
    let n = 0;
    for (let i = x * a.width, j = y * b.width, end = i + width; i < end; i++, j++) if (a.data[i] !== b.data[j]) n++;
    perRow[r] = n;
    total += n;
  }
  return { perRow, total };
}

function regionsOf(rows: Alignment, isChanged: (r: number) => boolean): Region[] {
  const n = rows.before.length;
  const bands: [number, number][] = [];
  for (let r = 0; r < n; r++) {
    if (!isChanged(r)) continue;
    const last = bands.at(-1);
    if (last && r - last[1] <= JOIN_WITHIN) last[1] = r;
    else bands.push([r, r]);
  }
  const span = (list: Int32Array, from: number, to: number) => {
    let [lo, hi] = [-1, -1];
    for (let r = from; r <= to; r++) if (list[r]! >= 0) { if (lo < 0) lo = list[r]!; hi = list[r]!; }
    return lo < 0 ? null : { top: lo, height: hi - lo + 1 };
  };
  return bands.map(([from, to]) => {
    const [lo, hi] = [Math.max(0, from - PADDING), Math.min(n - 1, to + PADDING)];
    return { before: span(rows.before, lo, hi), after: span(rows.after, lo, hi) };
  });
}

/** Compares every pixel. Nothing is resized, and no tolerance hides a difference. */
export function compare(a: Image, b: Image): Comparison {
  const width = Math.min(a.width, b.width);
  const count = (rows: Alignment) => {
    let [added, removed] = [0, 0];
    rows.before.forEach((x, r) => { if (x < 0) added++; else if (rows.after[r]! < 0) removed++; });
    const pixels = differingPixels(a, b, rows, width);
    return { rows, added, removed, ...pixels, cost: pixels.total + (added + removed) * width };
  };
  const straight = count(straightRows(a, b));
  const aligned = straight.cost ? count(alignRows(a, b)) : straight;
  const { rows, added, removed, perRow, total } = aligned.cost < straight.cost ? aligned : straight;
  const height = rows.before.length;

  const [left, right, diff] = [new Uint32Array(width * height), new Uint32Array(width * height), new Uint32Array(width * height)];
  for (let r = 0; r < height; r++) {
    const [x, y] = [rows.before[r]!, rows.after[r]!];
    const rowOf = (img: Image, at: number) => img.data.subarray(at * img.width, at * img.width + width);
    const [l, q] = [x < 0 ? rowOf(b, y) : rowOf(a, x), y < 0 ? rowOf(a, x) : rowOf(b, y)];
    left.set(l, r * width);
    right.set(q, r * width);
    for (let c = 0; c < width; c++) {
      const p = q[c]!;
      const grey = 200 + Math.round((((p & 255) * 0.3 + ((p >> 8) & 255) * 0.59 + ((p >> 16) & 255) * 0.11) * 55) / 255);
      let [red, green, blue] = [grey, grey, grey];
      if (x < 0) [red, green, blue] = [grey - 110, grey - 20, grey - 90];
      else if (y < 0) [red, green, blue] = [grey - 20, grey - 70, grey - 160];
      else if (l[c] !== p) [red, green, blue] = [214, 0, 90];
      diff[r * width + c] = ((255 << 24) | (Math.max(0, blue) << 16) | (Math.max(0, green) << 8) | Math.max(0, red)) >>> 0;
    }
  }
  const bytes = (d: Uint32Array) => new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  const visible = total ? pixelmatch(bytes(left), bytes(right), undefined, width, height, { threshold: VISIBLE_THRESHOLD }) : 0;
  const sameWidth = a.width === b.width;
  return {
    identical: total === 0 && added === 0 && removed === 0 && sameWidth,
    metrics: {
      changedPixels: total, visiblePixels: visible, comparedPixels: width * (height - added - removed), addedRows: added, removedRows: removed,
      before: { width: a.width, height: a.height }, after: { width: b.width, height: b.height },
    },
    regions: regionsOf(rows, (r) => perRow[r]! > 0 || rows.before[r]! < 0 || rows.after[r]! < 0),
    diff: { width, height, data: diff },
  };
}
