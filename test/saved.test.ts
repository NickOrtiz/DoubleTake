import { execFile, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Evidence, Snapshot } from "../src/core/schema.ts";
import { sha256 } from "../src/io/png.ts";

/** One site that changes over time, as a local site does during a ticket. */
let version: "old" | "new" = "old";
let visits = 0;
let newVisits = 0;
const layout = (body: string) => `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:16px sans-serif}div{height:200px;background:#eee}</style>${body}`;
const pages: Record<string, () => string | null> = {
  "/same/": () => layout("<div>Same</div>"),
  "/edited/": () => layout(`<div style="background:${version === "old" ? "blue" : "red"}">Edited</div>`),
  "/lucky/": () => layout(`<div>Visitor ${++visits}</div>`),
  // Changes by itself in the old version only. Later, only the saved second visit can show that.
  "/was-lucky/": () => layout(`<div>${version === "old" ? `Visitor ${++visits}` : "Fixed"}</div>`),
  // Drawn in one of two almost equal ways. The new version shows the old way on its third visit.
  "/two-ways/": () => layout(`<div style="background:${version === "new" && ++newVisits <= 2 ? "#efefef" : "#eeeeee"}">Photo</div>`),
  "/faint/": () => layout(`<div style="background:${version === "new" ? "#efefef" : "#eeeeee"}">Faint</div>`),
  "/added/": () => (version === "old" ? null : layout("<div>Added</div>")),
  "/deleted/": () => (version === "old" ? layout("<div>Deleted</div>") : null),
};
const server: Server = createServer((q, s) => {
  if (q.url === "/slow/") return;
  const body = pages[q.url!]?.() ?? null;
  if (body === null) return void s.writeHead(404).end("no");
  s.setHeader("content-type", "text/html").end(body);
});
const dir = mkdtempSync(join(tmpdir(), "double-take-saved-"));
const repo = join(dir, "repo");
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" }).trim();
const cli = (...args: string[]) => new Promise<{ code: number; out: string; err: string }>((ok) => execFile(process.execPath, ["src/cli.ts", ...args], (x, out, err) => ok({ code: x ? Number(x.code) : 0, out, err })));
const read = (name: string) => Evidence.parse(JSON.parse(readFileSync(join(dir, name, "visual-evidence.json"), "utf8")));
const files = (folder: string) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)).sort().map((f) => `${f} ${sha256(readFileSync(f))}`);
let site = "";
let saved: string;
let first: { code: number; out: string; err: string };

beforeAll(async () => {
  site = await new Promise<string>((ok) => server.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(repo, "a.txt"), "old");
  git("add", "-A");
  git("commit", "-qm", "old");
  saved = join(dir, "before");
  const list = ["/same/", "/edited/", "/lucky/", "/was-lucky/", "/two-ways/", "/faint/", "/added/", "/deleted/"].flatMap((p) => ["--page", p]);
  first = await cli("save", "--site", site, ...list, "--widths", "700", "--repo", repo, "--title", "T-1", "--out", saved);
  version = "new";
}, 60_000);
afterAll(() => {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("saved pictures", () => {
  it("records the code version, and which pages change by themselves", () => {
    const s = Snapshot.parse(JSON.parse(readFileSync(join(saved, "snapshot.json"), "utf8")));
    expect(s).toMatchObject({ complete: true, title: "T-1", planned: 8, site: { code: { commit: git("rev-parse", "HEAD"), uncommitted: false } } });
    expect(s.entries.map((e) => [e.path, e.repeats, e.shot.problem])).toEqual([
      ["/same/", true, null], ["/edited/", true, null], ["/lucky/", false, null], ["/was-lucky/", false, null], ["/two-ways/", true, null], ["/faint/", true, null], ["/added/", null, "The server answered 404"], ["/deleted/", true, null],
    ]);
    expect(first).toMatchObject({ code: 1, out: expect.stringContaining("7 of 8 pictures saved, 1 without a picture, 2 that move or change by themselves") });
  });

  it("compares the changed site with the old pictures, and leaves them untouched", async () => {
    const original = files(saved);
    writeFileSync(join(repo, "a.txt"), "new");
    const r = await cli("compare", "--saved", saved, "--after", site, "--after-repo", repo, "--out", join(dir, "all"));
    expect(r.code).toBe(1);
    const e = read("all");
    expect(Object.fromEntries(e.results.map((x) => [x.path, x.outcome]))).toEqual({
      "/same/": "unchanged", "/edited/": "changed", "/lucky/": "unsteady", "/was-lucky/": "unsteady", "/two-ways/": "unsteady", "/faint/": "changed", "/added/": "only-after", "/deleted/": "only-before",
    });
    expect(e.results.find((x) => x.path === "/was-lucky/")!.reason).toContain("The before version also looks different on a second visit");
    expect(e.results.find((x) => x.path === "/two-ways/")!.reason).toContain("On another visit, the after version looked exactly like the before picture");
    expect(e.results.find((x) => x.path === "/faint/")!.slight).toBe(true);
    expect(e.settings.screens).toEqual([{ id: "tablet", width: 700, height: 900 }]);
    expect(e.after.code!.uncommitted).toBe(true);
    expect(e.before.snapshot).not.toBeNull();
    expect(e.notes).toEqual(["Content that someone edited after the before pictures were saved also shows up as a change."]);
    expect(files(saved)).toEqual(original);
    // The report must work without the folder of saved pictures.
    for (const x of e.results) if (x.before?.image) expect(existsSync(join(dir, "all", x.before.image.file))).toBe(true);
  }, 30_000);

  it("says when a page was never saved, instead of making a before picture from the new site", async () => {
    const r = await cli("compare", "--saved", saved, "--after", site, "--page", "/same/", "--page", "/not-saved/", "--out", join(dir, "some"));
    expect(r.code).toBe(1);
    expect(read("some").results.map((x) => [x.outcome, x.before, x.metrics])).toEqual([["unchanged", expect.anything(), expect.anything()], ["no-before", null, null]]);
  }, 30_000);

  it("refuses a picture that someone changed or deleted", async () => {
    const copy = join(dir, "tampered");
    cpSync(saved, copy, { recursive: true });
    const s = Snapshot.parse(JSON.parse(readFileSync(join(copy, "snapshot.json"), "utf8")));
    const file = (p: string) => s.entries.find((e) => e.path === p)!.shot.image!.file;
    writeFileSync(join(copy, file("/same/")), readFileSync(join(copy, file("/edited/"))));
    rmSync(join(copy, file("/deleted/")));
    await cli("compare", "--saved", copy, "--after", site, "--page", "/same/", "--page", "/deleted/", "--out", join(dir, "t"));
    expect(read("t").results.map((x) => [x.outcome, x.reason])).toEqual([
      ["failed", "Before: The saved picture changed after it was taken."],
      ["failed", expect.stringContaining("Before: The saved picture is missing from its folder.")],
    ]);
  }, 30_000);

  it("refuses pictures from another browser version or computer", async () => {
    const copy = join(dir, "other");
    cpSync(saved, copy, { recursive: true });
    const text = readFileSync(join(copy, "snapshot.json"), "utf8");
    writeFileSync(join(copy, "snapshot.json"), text.replace(/"chromium [^"]+"/, '"chromium 1.0"'));
    const r = await cli("compare", "--saved", copy, "--after", site, "--out", join(dir, "o"));
    expect(r).toMatchObject({ code: 2, err: expect.stringContaining("taken with chromium 1.0") });
    expect(existsSync(join(dir, "o"))).toBe(false);
  });

  it("warns when the before code was not clean, or when both sides have the same commit", async () => {
    writeFileSync(join(repo, "a.txt"), "half done");
    const dirty = await cli("save", "--site", site, "--page", "/same/", "--widths", "700", "--repo", repo, "--out", join(dir, "dirty"));
    expect(dirty).toMatchObject({ code: 0, err: expect.stringContaining("uncommitted changes") });
    await cli("compare", "--saved", join(dir, "dirty"), "--after", site, "--out", join(dir, "d"));
    expect(read("d").notes[0]).toContain("not true before pictures");
    expect(readFileSync(join(dir, "d/report.html"), "utf8")).toContain("not true before pictures");
    git("checkout", "-q", "a.txt");
    await cli("compare", "--saved", saved, "--after", site, "--after-repo", repo, "--page", "/same/", "--out", join(dir, "e"));
    expect(read("e").notes[0]).toContain("the same commit on both sides");
  }, 30_000);

  it("keeps what it has when someone stops it, and the comparison shows the gap", async () => {
    const out = join(dir, "stopped");
    const child = spawn(process.execPath, ["src/cli.ts", "save", "--site", site, "--page", "/same/", "--page", "/slow/", "--widths", "700", "--concurrency", "1", "--out", out], { stdio: ["ignore", "ignore", "pipe"] });
    const code = new Promise((ok) => child.on("exit", ok));
    await new Promise<void>((ok) => child.stderr.on("data", (d) => { if (String(d).includes("1/2")) ok(); }));
    child.kill("SIGINT");
    expect(await code).toBe(1);
    await cli("compare", "--saved", out, "--after", site, "--page", "/same/", "--page", "/edited/", "--out", join(dir, "gap"));
    expect(read("gap").results.map((r) => r.outcome)).toEqual(["unchanged", "no-before"]);
    expect(read("gap").notes[0]).toBe("Saving the before pictures stopped early. 1 of 2 were saved.");
  }, 30_000);

  it("refuses options that do not fit", async () => {
    const x = ["--out", join(dir, "x")];
    const tries = await Promise.all([
      cli("compare", "--saved", saved, "--after", site, "--widths", "390", ...x), cli("compare", "--saved", saved, "--after", site, "--before", site, ...x), cli("compare", "--saved", dir, "--after", site, ...x),
      cli("compare", "--after", site, "--page", "/", ...x), cli("save", "--site", site, "--after", site, "--page", "/", ...x), cli("save", "--site", site, ...x),
      cli("save", "--site", site, "--page", "/same/", "--repo", dir, ...x), cli("save", "--site", site, "--page", "/same/", "--out", saved),
    ]);
    expect(tries.map((t) => t.code)).toEqual(tries.map(() => 2));
    expect(existsSync(join(dir, "x"))).toBe(false);
  }, 30_000);
});
