export interface Image { width: number; height: number; data: Uint32Array }

/** Pairs of rows, from top to bottom. -1 means that the row exists on one side only. */
export interface Alignment { before: Int32Array; after: Int32Array }

/** A shorter run of equal rows than this can be a coincidence, so it does not count as a match. */
const MIN_RUN = 6;

function hashRows(img: Image, width: number): Uint32Array {
  const out = new Uint32Array(img.height);
  for (let y = 0; y < img.height; y++) {
    let h = 2166136261;
    for (let i = y * img.width, end = i + width; i < end; i++) h = Math.imul(h ^ img.data[i]!, 16777619) ^ (h >>> 15);
    out[y] = h >>> 0;
  }
  return out;
}

/** Longest list of anchors that are in order on both sides. */
function inOrder(anchors: [number, number][]): [number, number][] {
  const tails: number[] = [];
  const previous = new Int32Array(anchors.length).fill(-1);
  anchors.forEach(([, y], i) => {
    let [lo, hi] = [0, tails.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (anchors[tails[mid]!]![1] < y) lo = mid + 1;
      else hi = mid;
    }
    if (lo) previous[i] = tails[lo - 1]!;
    tails[lo] = i;
  });
  const out: [number, number][] = [];
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]!) out.push(anchors[i]!);
  return out.reverse();
}

/** Lines up two pages, so that content which only moved down is not reported as changed. */
export function alignRows(a: Image, b: Image): Alignment {
  const width = Math.min(a.width, b.width);
  const [ha, hb] = [hashRows(a, width), hashRows(b, width)];
  const same = (x: number, y: number) => {
    if (ha[x] !== hb[y]) return false;
    for (let i = x * a.width, j = y * b.width, end = i + width; i < end; i++, j++) if (a.data[i] !== b.data[j]) return false;
    return true;
  };
  // Rows that appear once on each side are safe anchors. Blank rows are not.
  const seen = new Map<number, { x: number; y: number; na: number; nb: number }>();
  ha.forEach((h, x) => { const s = seen.get(h); if (s) s.na++; else seen.set(h, { x, y: -1, na: 1, nb: 0 }); });
  hb.forEach((h, y) => { const s = seen.get(h); if (s) { s.nb++; s.y = y; } });
  const anchors = inOrder([...seen.values()].filter((s) => s.na === 1 && s.nb === 1).map((s): [number, number] => [s.x, s.y]).sort((p, q) => p[0] - q[0]));

  const [before, after]: [number[], number[]] = [[], []];
  let [i, j] = [0, 0];
  const pair = (x: number, y: number) => { before.push(x); after.push(y); };
  const differing = (x: number, y: number) => {
    let n = 0;
    for (let p = x * a.width, q = y * b.width, end = p + width; p < end; p++, q++) if (a.data[p] !== b.data[q]) n++;
    return n;
  };
  /**
   * Between two matches, one side can have extra rows. Rows above the extra ones pair from the top,
   * and rows below them pair from the bottom. This finds the split that leaves the fewest differences.
   */
  const gap = (x: number, y: number) => {
    const [m, n] = [x - i, y - j];
    const pairs = Math.min(m, n);
    let split = pairs;
    if (m !== n && pairs) {
      let cost = 0;
      for (let t = 0; t < pairs; t++) cost += differing(i + t, j + t);
      let best = cost;
      for (let t = pairs - 1; t >= 0; t--) {
        cost += differing(x - pairs + t, y - pairs + t) - differing(i + t, j + t);
        if (cost < best) [best, split] = [cost, t];
      }
    }
    for (let t = 0; t < split; t++) pair(i++, j++);
    while (x - i > pairs - split) pair(i++, -1);
    while (y - j > pairs - split) pair(-1, j++);
    while (i < x && j < y) pair(i++, j++);
    while (i < x) pair(i++, -1);
    while (j < y) pair(-1, j++);
  };
  while (i < a.height && j < b.height && same(i, j)) pair(i++, j++);
  for (const [ax, ay] of [...anchors, [a.height, b.height] as const]) {
    if (ax < i || ay < j) continue;
    const isEnd = ax === a.height && ay === b.height;
    let [x, y] = [ax, ay];
    while (x > i && y > j && same(x - 1, y - 1)) { x--; y--; }
    let [ex, ey] = [ax, ay];
    while (ex < a.height && ey < b.height && same(ex, ey)) { ex++; ey++; }
    if (!isEnd && ex - x < MIN_RUN) continue;
    gap(x, y);
    while (i < ex) pair(i++, j++);
  }
  return { before: Int32Array.from(before), after: Int32Array.from(after) };
}

/** Pairs row 1 with row 1, row 2 with row 2, and so on. */
export function straightRows(a: Image, b: Image): Alignment {
  const n = Math.max(a.height, b.height);
  const rows = (h: number) => Int32Array.from({ length: n }, (_, y) => (y < h ? y : -1));
  return { before: rows(a.height), after: rows(b.height) };
}
