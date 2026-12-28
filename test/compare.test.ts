import { describe, expect, it } from "vitest";
import type { Image } from "../src/core/align.ts";
import { compare } from "../src/core/compare.ts";
import { judge, judgeMissing } from "../src/core/judge.ts";

const W = 60;
/** Each row is a different color, except for blank rows. */
const rows = (...list: (number | "blank")[]): Image => ({ width: W, height: list.length, data: Uint32Array.from(list.flatMap((n) => Array(W).fill(n === "blank" ? 0xffffffff : (0xff000000 | (n * 2654435)) >>> 0))) });
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
const paint = (img: Image, x: number, y: number, w: number, h: number, color = 0xff0000ff): Image => {
  const data = img.data.slice();
  for (let r = y; r < y + h; r++) data.fill(color, r * img.width + x, r * img.width + x + w);
  return { ...img, data };
};

describe("compare", () => {
  const page = rows(...range(1, 100), ...Array(40).fill("blank"), ...range(200, 100));

  it("finds no difference in the same page", () => {
    expect(compare(page, page)).toMatchObject({ identical: true, regions: [], metrics: { changedPixels: 0, comparedPixels: W * 240 } });
  });

  it("counts the exact pixels of a change in place", () => {
    const c = compare(page, paint(page, 10, 50, 20, 5));
    expect(c.metrics).toMatchObject({ changedPixels: 100, addedRows: 0, removedRows: 0 });
    expect(c.regions).toEqual([{ before: { top: 26, height: 53 }, after: { top: 26, height: 53 } }]);
  });

  it("reports only the new rows when content is pushed down", () => {
    const c = compare(page, rows(...range(1, 100), ...range(500, 30), ...Array(40).fill("blank"), ...range(200, 100)));
    expect(c.metrics).toMatchObject({ changedPixels: 0, addedRows: 30, removedRows: 0, comparedPixels: W * 240 });
    expect(c.regions).toEqual([{ before: { top: 76, height: 48 }, after: { top: 76, height: 78 } }]);
    expect(c.identical).toBe(false);
    expect(c.diff.height).toBe(270);
  });

  it("finds new rows between content that also changed slightly", () => {
    const before = rows(...range(1, 40), ...Array(30).fill("blank"), ...range(200, 60));
    const after = paint(rows(...range(1, 40), ...range(500, 25), ...Array(30).fill("blank"), ...range(200, 60)), 0, 95, 5, 10);
    const c = compare(paint(before, 0, 40, 1, 1, 0xff123456), after);
    expect(c.metrics).toMatchObject({ addedRows: 25, removedRows: 0, changedPixels: 51 });
    const back = compare(after, paint(before, 0, 40, 1, 1, 0xff123456));
    expect(back.metrics).toMatchObject({ addedRows: 0, removedRows: 25, changedPixels: 51 });
  });

  it("reports removed rows, and a separate change further down", () => {
    const after = paint(rows(...range(1, 80), ...Array(40).fill("blank"), ...range(200, 100)), 0, 200, 10, 2);
    const c = compare(page, after);
    expect(c.metrics).toMatchObject({ removedRows: 20, addedRows: 0, changedPixels: 20 });
    expect(c.regions).toHaveLength(2);
  });

  it("never drops a row, even when nothing matches", () => {
    const c = compare(rows(...range(1, 30)), rows(...range(900, 45)));
    expect(c.metrics.comparedPixels).toBe(W * 30);
    expect(c.metrics.addedRows).toBe(15);
    expect(c.metrics.changedPixels).toBe(W * 30);
  });

  it("does not call pages of a different width identical", () => {
    const wide = { width: 70, height: 2, data: new Uint32Array(140).fill(0xffffffff) };
    const c = compare(rows("blank", "blank"), wide);
    expect(c.identical).toBe(false);
    expect(judge(c, true, { before: compare(page, page), after: compare(page, page) })).toMatchObject({ outcome: "changed", slight: false, reason: "The page is now 70 pixels wide. It was 60." });
  });

  it("keeps a very small color change, and calls it slight", () => {
    const grey = rows(...Array(20).fill("blank"));
    const c = compare(grey, paint(grey, 0, 0, W, 20, 0xfffefefe));
    expect(c.metrics).toMatchObject({ changedPixels: W * 20, visiblePixels: 0 });
    expect(judge(c, true, { before: compare(grey, grey), after: compare(grey, grey) })).toMatchObject({ outcome: "changed", slight: true });
  });
});

describe("judge", () => {
  const a = rows(...range(1, 50));
  const b = paint(a, 0, 0, 9, 9);
  const [same, different] = [compare(a, a), compare(a, b)];

  it.each([
    ["steady, same", same, true, null, "unchanged"],
    ["same, but it never settled", same, false, null, "unsteady"],
    ["different, both sides repeat", different, true, { before: same, after: same }, "changed"],
    ["the before side changes by itself", different, true, { before: different, after: same }, "unsteady"],
    ["the after side changes by itself", different, true, { before: same, after: different }, "unsteady"],
    ["the second visit failed", different, true, { before: null, after: same }, "unsteady"],
    ["different, never settled", different, false, null, "unsteady"],
  ] as const)("%s", (_, c, settled, noise, outcome) => expect(judge(c, settled, noise).outcome).toBe(outcome));

  const ok = { problem: null, httpStatus: 200 };
  it.each([
    [ok, ok, undefined],
    [ok, { problem: "The server answered 404", httpStatus: 404 }, "only-before"],
    [{ problem: "The server answered 404", httpStatus: 404 }, ok, "only-after"],
    [ok, { problem: "The server answered 500", httpStatus: 500 }, "failed"],
    [{ problem: "Timeout", httpStatus: null }, ok, "failed"],
    [{ problem: "x", httpStatus: 404 }, { problem: "x", httpStatus: 404 }, "failed"],
  ])("missing screenshots %#", (x, y, outcome) => expect(judgeMissing(x, y)?.outcome).toBe(outcome));
});
