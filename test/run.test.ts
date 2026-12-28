import { execFile, spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Evidence, Evidence as Schema } from "../src/core/schema.ts";
import { siteAddress, toTargets } from "../src/core/targets.ts";
import { sha256 } from "../src/io/png.ts";
import { run } from "../src/io/run.ts";

const layout = (body: string, css = "") => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0;font:16px sans-serif}section{height:300px;padding:20px;border-bottom:1px solid}.cta{background:#036;color:#fff;width:200px;height:50px}${css}</style>${body}`;
const parts = '<section>One</section><section><div class="cta">Buy</div></section><section>Three</section>';
let visits = 0;
function site(version: "before" | "after"): Server {
  const now = version === "after";
  const pages: Record<string, () => string | number | { to: string }> = {
    "/same/": () => layout(parts),
    "/color/": () => layout(parts, now ? ".cta{background:#063}" : ""),
    "/phone/": () => layout(parts, now ? "@media(max-width:600px){.cta{width:100%}}" : ""),
    "/taller/": () => layout(now ? parts.replace("<section>Three", "<section>New</section><section>Three") : parts),
    "/wide/": () => layout(parts + (now ? '<div style="width:1500px;height:5px;background:red"></div>' : "")),
    "/gone/": () => (now ? 404 : layout(parts)),
    "/new/": () => (now ? layout(parts) : 404),
    "/broken/": () => (now ? 500 : layout(parts)),
    "/private/": () => (now ? { to: "/login/" } : layout(parts)),
    "/login/": () => layout("Sign in"),
    "/lucky/": () => layout(`${parts}<p>Visitor ${++visits}</p>`),
    "/clock/": () => layout(`${parts}<p id="t"></p><script>let n=0;setInterval(()=>{t.textContent="Tick "+ ++n},20)</script>`),
    "/deep/": () => layout(`${parts}<div style="height:9000px"></div><div class="cta" style="background:${now ? "red" : "blue"}">Deep</div>`),
    "/lazy/": () => layout(`${parts}<div style="height:3000px"></div><img loading="lazy" src="/dot.svg" width="50" height="50"><img src="/missing.png" width="9" height="9">`),
    "/outside/": () => layout(`${parts}<img src="http://outside.localhost:9/ad.png"><img src="http://images.localhost:9/logo.png">`),
    "/moved/": () => (now ? 404 : layout(parts)),
    "/moved-here/": () => (now ? layout(parts) : 404),
  };
  return createServer((q, s) => {
    const path = new URL(q.url!, "http://x").pathname;
    if (path === "/dot.svg") return void s.setHeader("content-type", "image/svg+xml").end('<svg xmlns="http://www.w3.org/2000/svg"><rect width="50" height="50" fill="green"/></svg>');
    const r = pages[path]?.() ?? (path === "/slow/" ? null : 404);
    if (r === null) return;
    if (typeof r === "number") return void s.writeHead(r).end("error");
    if (typeof r === "object") return void s.writeHead(302, { location: r.to }).end();
    s.setHeader("content-type", "text/html").end(r);
  });
}

const dir = mkdtempSync(join(tmpdir(), "double-take-"));
const servers = [site("before"), site("after")];
let [before, after] = ["", ""];
let e: Evidence;
const nasty = '/same/?q="><img src=x onerror=alert(1)>';
const find = (path: string, screen = "desktop") => e.results.find((r) => r.path === path && r.screen === screen)!;

beforeAll(async () => {
  [before, after] = (await Promise.all(servers.map((s) => new Promise<string>((ok) => s.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)))))) as [string, string];
  e = await run({
    before: { address: siteAddress(before, "b"), version: "abc", code: null }, after: { address: siteAddress(after, "a"), version: null, code: null }, out: join(dir, "run"), title: "<b>T-1</b>", concurrency: 5, timeout: 8000,
    targets: toTargets(["/same/", "/color/", "/phone/", "/taller/", "/wide/", "/gone/", "/new/", "/broken/", "/private/", "/lucky/", "/clock/", "/lazy/", "/outside/", "/deep/", { path: "/moved/", afterPath: "/moved-here/" }, nasty]),
    look: { blockOutside: true, allow: ["images.localhost"], screens: [{ id: "phone", width: 390, height: 844 }, { id: "desktop", width: 1280, height: 900 }] },
  });
}, 60_000);
afterAll(() => {
  servers.forEach((s) => { s.closeAllConnections(); s.close(); });
  rmSync(dir, { recursive: true, force: true });
});

describe("a run against two versions of a site", () => {
  it.each([
    ["/same/", "unchanged", "unchanged"], ["/color/", "changed", "changed"], ["/phone/", "changed", "unchanged"], ["/taller/", "changed", "changed"], ["/wide/", "changed", "changed"],
    ["/gone/", "only-before", "only-before"], ["/new/", "only-after", "only-after"], ["/broken/", "failed", "failed"], ["/private/", "failed", "failed"],
    ["/lucky/", "unsteady", "unsteady"], ["/clock/", "unsteady", "unsteady"], ["/lazy/", "unchanged", "unchanged"], ["/outside/", "unchanged", "unchanged"], ["/moved/", "unchanged", "unchanged"],
  ])("%s: phone %s, desktop %s", (path, phone, desktop) => expect([find(path, "phone").outcome, find(path).outcome]).toEqual([phone, desktop]));

  it("measures the exact change", () => {
    expect(find("/color/").regions).toHaveLength(1);
    expect(find("/color/").metrics!.changedPixels).toBeGreaterThan(9000);
    expect(find("/color/").metrics!.changedPixels).toBeLessThanOrEqual(10_000);
    expect(find("/taller/").metrics).toMatchObject({ addedRows: 341, removedRows: 0, changedPixels: 0 });
  });

  it("says why a page could not be compared, and leaves the numbers empty", () => {
    expect(find("/private/")).toMatchObject({ reason: "After: The page sends visitors to /login/.", metrics: null, diff: null });
    expect(find("/broken/").reason).toBe("After: The server answered 500.");
    expect(find("/gone/").before!.image).not.toBeNull();
  });

  it("repeats a screenshot until two in a row match, and gives up on a page that keeps moving", () => {
    expect(find("/same/").before).toMatchObject({ settled: true, shotsTaken: 2 });
    expect(find("/clock/").before).toMatchObject({ settled: false, shotsTaken: 6 });
    expect(find("/clock/").reason).toContain("did not stop moving");
  });

  it("records loading problems and blocked sites", () => {
    expect(find("/lazy/").before!.warnings).toEqual(["1 image did not load"]);
    expect(find("/outside/").after!.blockedHosts).toEqual(["outside.localhost"]);
  });

  it("writes evidence that matches the files", () => {
    const saved = Schema.parse(JSON.parse(readFileSync(join(dir, "run/visual-evidence.json"), "utf8")));
    expect(saved).toEqual(e);
    expect(saved.complete).toBe(true);
    expect(saved.notes).toEqual([expect.stringContaining("different addresses")]);
    for (const r of saved.results) for (const s of [r.before, r.after]) if (s?.image) expect(sha256(readFileSync(join(dir, "run", s.image.file)))).toBe(s.image.sha256);
  });

  it("loads every cropped picture while someone scrolls, without opening the full page", async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(pathToFileURL(join(dir, "run/report.html")).href);
    const crops = page.locator(".crop img");
    expect(await crops.count()).toBeGreaterThan(10);
    for (const crop of await crops.all()) {
      await crop.locator("..").scrollIntoViewIfNeeded();
      await expect.poll(() => crop.evaluate((i: HTMLImageElement) => i.naturalWidth), { timeout: 2000 }).toBeGreaterThan(0);
    }
    await browser.close();
  }, 30_000);

  it("makes a report that works after it moves, with safe text", async () => {
    cpSync(join(dir, "run"), join(dir, "copy"), { recursive: true });
    renameSync(join(dir, "copy"), join(dir, "moved report"));
    const browser = await chromium.launch();
    const page = await browser.newPage();
    const problems: string[] = [];
    page.on("dialog", (d) => { problems.push("dialog"); void d.dismiss(); });
    page.on("pageerror", (x) => problems.push(x.message));
    page.on("request", (q) => { if (!/^(file|data):/.test(q.url())) problems.push(q.url()); });
    await page.goto(pathToFileURL(join(dir, "moved report/report.html")).href);
    await page.evaluate(() => { document.querySelectorAll("details").forEach((d) => (d.open = true)); document.querySelectorAll("img").forEach((i) => (i.loading = "eager")); });
    await page.waitForFunction(() => [...document.images].every((i) => i.complete));
    expect(await page.evaluate(() => [...document.images].filter((i) => !i.naturalWidth).length)).toBe(0);
    expect(await page.locator("h1").textContent()).toBe("Double Take: <b>T-1</b>");
    await page.selectOption("select[name=outcome]", "failed");
    expect(await page.locator("article:visible h2").allTextContents()).toEqual(["/broken/", "/private/"]);
    expect(problems).toEqual([]);
    await browser.close();
  });
});

describe("the command", () => {
  const cli = (...args: string[]) => new Promise<{ code: number; out: string; err: string }>((ok) => execFile(process.execPath, ["src/cli.ts", ...args], (x, out, err) => ok({ code: x ? Number(x.code) : 0, out, err })));
  const base = () => ["compare", "--before", before, "--after", after];

  it("exits with 0 when pages changed, and 1 when a page has no certain result", async () => {
    const [a, b] = await Promise.all([cli(...base(), "--page", "/color/", "--widths", "800", "--out", join(dir, "c1")), cli(...base(), "--page", "/broken/", "--widths", "800", "--out", join(dir, "c2"))]);
    expect(a).toMatchObject({ code: 0 });
    expect(a.out).toContain("changed: 1");
    expect(b.code).toBe(1);
  }, 30_000);

  it("refuses bad input and never overwrites a run", async () => {
    const tries = await Promise.all([
      cli(...base(), "--page", "/same/", "--out", join(dir, "run")), cli(...base(), "--page", "//evil.example/", "--out", join(dir, "x")), cli(...base(), "--page", "/a/../../b", "--out", join(dir, "x")),
      cli("compare", "--before", "file:///etc", "--after", after, "--page", "/", "--out", join(dir, "x")), cli("compare", "--before", "http://me:pw@127.0.0.1", "--after", after, "--page", "/", "--out", join(dir, "x")),
      cli(...base(), "--out", join(dir, "x")), cli(...base(), "--page", "/", "--widths", "wide", "--out", join(dir, "x")), cli(...base(), "--pages", "nope.json", "--out", join(dir, "x")), cli(...base(), "--wat"), cli(...base(), "--page", "/", "--allow", "a.example", "--out", join(dir, "x")),
    ]);
    expect(tries.map((t) => t.code)).toEqual(tries.map(() => 2));
    expect(tries[0]!.err).toContain("never overwritten");
    expect(existsSync(join(dir, "x"))).toBe(false);
  }, 30_000);

  it("marks the run as unfinished when someone stops it", async () => {
    const out = join(dir, "stopped");
    const child = spawn(process.execPath, ["src/cli.ts", ...base(), "--page", "/slow/", "--page", "/same/", "--widths", "800", "--concurrency", "1", "--out", out]);
    const code = new Promise((ok) => child.on("exit", ok));
    while (!existsSync(join(out, "report.html"))) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 400));
    child.kill("SIGINT");
    expect(await code).toBe(1);
    const saved = Schema.parse(JSON.parse(readFileSync(join(out, "visual-evidence.json"), "utf8")));
    expect(saved).toMatchObject({ complete: false, finishedAt: null, counts: { "not-run": 2 } });
    expect(readFileSync(join(out, "report.html"), "utf8")).toContain("This run did not finish");
  }, 30_000);
});
