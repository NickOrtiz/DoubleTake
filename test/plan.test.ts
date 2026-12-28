import { execFile, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Evidence } from "../src/core/schema.ts";

let version: "old" | "new" = "old";
let visits = 0;
const layout = (color: string, text = "Text") => `<!doctype html><meta charset="utf-8"><style>body{margin:0}div{height:200px;background:${color}}</style><div>${text}</div>`;
const changes = () => layout(version === "old" ? "blue" : "red");
const pages: Record<string, () => string> = {
  "/listed/": changes, "/other/": changes, "/surprise/": changes, "/quiet/": () => layout("white"), "/": () => layout("white"), "/other-quiet/": () => layout("white"), "/calm/": () => layout("white"),
  "/lucky/": () => layout("white", `Visitor ${++visits}`),
};
const server: Server = createServer((q, s) => {
  const body = pages[q.url!]?.();
  s.writeHead(body ? 200 : 404, { "content-type": "text/html" }).end(body ?? layout("yellow", "Not found"));
});
const dir = mkdtempSync(join(tmpdir(), "double-take-plan-"));
const repo = join(dir, "repo");
const blast = join(dir, "blast-radius");
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" }).trim();
const cli = (...args: string[]) => new Promise<{ code: number; out: string; err: string }>((ok) => execFile(process.execPath, ["src/cli.ts", ...args], (x, out, err) => ok({ code: x ? Number(x.code) : 0, out, err })));
const evidence = (name: string) => Evidence.parse(JSON.parse(readFileSync(join(dir, name, "visual-evidence.json"), "utf8")));
const checklist = (name: string) => readFileSync(join(dir, name, "checklist.md"), "utf8");
const edit = (file: string, from: string, to: string) => writeFileSync(join(blast, file), readFileSync(join(blast, file), "utf8").replaceAll(from, to));
let site = "";
let compare: string[] = [];

beforeAll(async () => {
  site = await new Promise<string>((ok) => server.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
  cpSync("test/fixtures/blast-radius", blast, { recursive: true });
  execFileSync("git", ["init", "-q", repo]);
  git("commit", "-q", "--allow-empty", "-m", "base");
  edit("verification-plan.json", "BASE", git("rev-parse", "HEAD"));
  const r = await cli("save", "--site", site, "--inventory", join(blast, "inventory.json"), "--widths", "390", "--repo", repo, "--out", join(dir, "before"));
  // The test page for "not found" answers 404, and that is a good picture.
  expect(r).toMatchObject({ code: 0, out: expect.stringContaining("9 of 9 pictures saved") });
  git("commit", "-q", "--allow-empty", "-m", "head");
  edit("verification-plan.json", "HEAD", git("rev-parse", "HEAD"));
  version = "new";
  compare = ["compare", "--plan", join(blast, "verification-plan.json"), "--saved", join(dir, "before"), "--after", site, "--after-repo", repo];
}, 60_000);
afterAll(() => {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a Blast Radius plan", () => {
  it("checks every affected page, and writes one checklist for QA", async () => {
    const r = await cli(...compare, "--out", join(dir, "affected"));
    expect(r.out).toContain("checklist.md");
    const e = evidence("affected");
    expect(e.title).toBe("T-7");
    expect(e.results.map((x) => [x.path, x.plan!.role, x.outcome])).toEqual([
      ["/listed/", "listed", "changed"], ["/quiet/", "listed", "unchanged"], ["/", "sample", "unchanged"], ["/no-such-page/", "sample", "unchanged"],
      ["/other/", "same-code", "changed"], ["/other-quiet/", "same-code", "unchanged"], ["/lucky/", "same-code", "unsteady"],
    ]);
    expect(e.results[0]!.plan).toEqual({ role: "listed", targetId: "v1", findingIds: ["f1", "f2"], areas: ["Card block", "Hero block"] });
    expect(e.plan).toMatchObject({ analysisId: "analysis-1", coverage: "partial", notCompared: 0, manualChecks: [{ id: "m1" }], unknowns: ["includes/odd.php has PHP with an unknown scope."] });
    expect(checklist("affected")).toBe(`# QA check: T-7

## What the pictures show

Double Take compared 7 pages before and after the change: 2 changed, 1 not certain, 4 with no change. [See the pictures](report.html).

Also look at these pages. They are not on the list below:

- [ ] \`/other/\`: **looks different** ([pictures](report.html#page-c005))

1 other page moves or changes by itself, so the pictures prove nothing there: \`/lucky/\`.

**Before you trust the pictures:**

- Content that someone edited after the before pictures were saved also shows up as a change.

## Check these pages

- [ ] \`/listed/\`: Card block and Hero block. Pictures: **looks different** ([pictures](report.html#page-c001)).
- [ ] \`/quiet/\`: Card block. Pictures: looks the same.

3 other pages use the same code. If you find a problem, check some of those too. They are in \`details.md\`.

## Then check a few other pages

The menu script can affect any page. Try these:

- [ ] \`/\`. Pictures: looks the same.

## What to look for

- **Card block**: colors on mobile and desktop

---

Double Take compared pictures of each full page as it first loads. No other tests were run. A page that is not listed can still be affected. Reasons and evidence are in \`details.md\`.
`);
    const html = readFileSync(join(dir, "affected/report.html"), "utf8");
    for (const id of checklist("affected").matchAll(/report\.html#([\w-]+)/g)) expect(html).toContain(`id="${id[1]}"`);
    expect(html).toContain("On the QA list: Card block, Hero block.");
    expect(html).toContain("Check hover, keyboard focus and active states");
    expect(existsSync(join(dir, "affected/details.md"))).toBe(true);
    expect(readFileSync(join(blast, "report.md"), "utf8")).toBe(readFileSync("test/fixtures/blast-radius/report.md", "utf8"));
  }, 30_000);

  it("finds a changed page that Blast Radius did not name", async () => {
    await cli(...compare, "--every-saved-page", "--out", join(dir, "every"));
    const roles = Object.fromEntries(evidence("every").results.map((x) => [x.path, [x.plan!.role, x.outcome]]));
    expect(roles).toMatchObject({ "/surprise/": ["not-expected", "changed"], "/calm/": ["not-expected", "unchanged"] });
    expect(checklist("every")).toMatch(/\*\*Blast Radius did not expect these pages to change\.\*\* Ask the engineer about them:\n\n- \[ \] `\/surprise\/`: \*\*looks different\*\*/);
  }, 30_000);

  it("says how many affected pages it left out", async () => {
    await cli(...compare, "--listed-only", "--out", join(dir, "listed"));
    expect(evidence("listed").results).toHaveLength(4);
    expect(checklist("listed")).toContain("3 other affected pages were not photographed.");
  }, 30_000);

  it("uses the screens from the plan when both sites run", async () => {
    await cli("compare", "--plan", join(blast, "verification-plan.json"), "--before", site, "--after", site, "--listed-only", "--out", join(dir, "live"));
    const e = evidence("live");
    expect(e.settings.screens.map((s) => s.width)).toEqual([390]);
    expect(e.notes).toEqual([expect.stringContaining("The code version of a side is not known")]);
  }, 30_000);

  it("warns when the pictures and the analysis are about different commits or screens", async () => {
    const other = join(dir, "other");
    cpSync(blast, other, { recursive: true });
    const file = join(other, "verification-plan.json");
    const p = JSON.parse(readFileSync(file, "utf8"));
    p.baseline.commit = "1".repeat(40);
    p.candidate.commit = "2".repeat(40);
    p.viewports.push({ id: "desktop", width: 1280, height: 900 });
    writeFileSync(file, JSON.stringify(p));
    rmSync(join(other, "report.md"));
    await cli("compare", "--plan", file, "--saved", join(dir, "before"), "--after", site, "--after-repo", repo, "--listed-only", "--out", join(dir, "w"));
    expect(evidence("w").notes.slice(0, 3)).toEqual([expect.stringContaining("compared from commit 11111111"), expect.stringContaining("studied commit 22222222"), expect.stringContaining("asked for screens 1280 pixels wide")]);
    expect(checklist("w")).toContain("The Blast Radius checklist was not next to its plan");
    expect(checklist("w")).toContain("compared from commit 11111111");
  }, 30_000);

  it("refuses plans that it cannot trust", async () => {
    const bad = async (name: string, file: string, change: (x: Record<string, unknown>) => void) => {
      const folder = join(dir, name);
      cpSync(blast, folder, { recursive: true });
      const x = JSON.parse(readFileSync(join(folder, file), "utf8"));
      change(x);
      writeFileSync(join(folder, file), JSON.stringify(x));
      return cli("compare", "--plan", join(folder, "verification-plan.json"), "--saved", join(dir, "before"), "--after", site, "--out", join(dir, "x"));
    };
    const tries = await Promise.all([
      bad("b1", "verification-plan.json", (x) => (x.schemaVersion = "9.0")), bad("b2", "impact.json", (x) => (x.analysisId = "another")),
      bad("b3", "verification-plan.json", (x) => ((x.targets as { path: string }[])[0]!.path = "https://evil.example/")),
      bad("b4", "verification-plan.json", (x) => { x.targets = []; x.notSelected = []; }),
      cli(...compare, "--page", "/", "--out", join(dir, "x")), cli("compare", "--saved", join(dir, "before"), "--after", site, "--listed-only", "--out", join(dir, "x")),
      cli(...compare, "--listed-only", "--every-saved-page", "--out", join(dir, "x")),
    ]);
    expect(tries.map((t) => t.code)).toEqual(tries.map(() => 2));
    expect(tries[0]!.err).toContain("version 9.0");
    expect(tries[1]!.err).toContain("different runs");
    expect(tries[3]!.err).toContain("found no page that this change can affect");
    expect(existsSync(join(dir, "x"))).toBe(false);
  }, 30_000);
});
