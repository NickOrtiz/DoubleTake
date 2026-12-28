import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Browser, chromium } from "playwright";
import { VISIBLE_THRESHOLD, compare } from "../core/compare.ts";
import { isFaint, judge, judgeMissing } from "../core/judge.ts";
import { toHtml } from "../core/report.ts";
import { type Code, Evidence, Outcome, type Result, SCHEMA_VERSION, type Settings, type Shot, Snapshot } from "../core/schema.ts";
import { type Plan, type Planned, type Reach, planNotes, planTargets } from "../core/plan.ts";
import { toChecklist } from "../core/checklist.ts";
import { InputError, type Target } from "../core/targets.ts";
import { type Capture, LOCALE, TIMEZONE } from "./capture.ts";
import { decode, encode, sha256 } from "./png.ts";
import { type Screen, type Source, liveSite, loadSnapshot, savedPictures } from "./source.ts";

/** More visits to the new version when a difference is too faint to see. */
const FAINT_VISITS = 4;
const TOOL = "double-take 0.3.0";

interface Common { out: string; title: string | null; concurrency: number; timeout: number; signal?: AbortSignal; log?: (line: string) => void }
interface Look { screens: Screen[]; blockOutside: boolean; allow: string[] }
interface Site { address: URL; version: string | null; code: Code | null }
export interface SaveOptions extends Common, Look { site: Site; targets: Target[] }
/** Saved pictures bring their own screens and blocking, so that both sides are taken the same way. */
export type RunOptions = Common & { after: Site; targets: Target[] | null; plan?: Plan; reach?: Reach } & ({ before: Site; look: Look } | { saved: string });

function writeAtomic(file: string, data: string | Buffer) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, data);
  renameSync(`${file}.tmp`, file);
}
function emptyFolder(out: string) {
  mkdirSync(out, { recursive: true });
  if (readdirSync(out).length) throw new InputError(`${out} is not empty. Results are never overwritten. Choose a new folder`);
}
const newId = (prefix: string, at: string) => `${prefix}-${at.slice(0, 19).replace(/\D/g, "")}-${randomBytes(3).toString("hex")}`;
const sideOf = (s: Site) => ({ address: s.address.href, version: s.version, code: s.code });
const settingsOf = (browser: Browser, look: Look): Settings => ({
  browser: `chromium ${browser.version()}`, platform: `${process.platform} ${process.arch}`, locale: LOCALE, timezone: TIMEZONE, colorScheme: "light", reducedMotion: true,
  blockOutside: look.blockOutside, allowedHosts: look.allow, screens: look.screens,
});

function toShot(out: string, file: string, { png, ...c }: Capture): Shot {
  if (!png) return { ...c, image: null };
  writeAtomic(join(out, file), png);
  return { ...c, image: { file, sha256: sha256(png), width: png.readUInt32BE(16), height: png.readUInt32BE(20) } };
}

/** Starts a browser, works through a list, and stops cleanly when someone presses Ctrl+C. */
async function withBrowser<T>(o: Common, work: (browser: Browser, each: <J>(jobs: J[], run: (job: J) => Promise<(() => string) | null>) => Promise<void>) => Promise<T>): Promise<T> {
  // Playwright would end the program on Ctrl+C before the results are saved.
  const browser = await chromium.launch({ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  const stop = () => void browser.close().catch(() => {});
  o.signal?.addEventListener("abort", stop, { once: true });
  try {
    return await work(browser, async (jobs, run) => {
      const queue = [...jobs];
      let done = 0;
      await Promise.all(Array.from({ length: Math.min(o.concurrency, jobs.length) }, async () => {
        for (let job = queue.shift(); job !== undefined && !o.signal?.aborted; job = queue.shift()) {
          const finish = await run(job);
          // A picture that was cut off by stopping the run is not a failed page.
          if (o.signal?.aborted || !finish) break;
          const line = finish();
          o.log?.(`${++done}/${jobs.length}  ${line}`);
        }
      }));
    });
  } finally {
    o.signal?.removeEventListener("abort", stop);
    await browser.close().catch(() => {});
  }
}

/** Saves pictures of one version, with a second visit to each page. The old version is gone later, so this is the only chance. */
export async function save(o: SaveOptions): Promise<Snapshot> {
  emptyFolder(o.out);
  return withBrowser(o, async (browser, each) => {
    const startedAt = new Date().toISOString();
    const jobs = o.targets.flatMap(({ path, notFound }) => o.screens.map((screen) => ({ path, notFound, screen }))).map((j, i) => ({ ...j, file: `images/s${String(i + 1).padStart(4, "0")}.png` }));
    const entries: Snapshot["entries"] = [];
    const snapshotId = newId("before", startedAt);
    const write = (complete: boolean) => {
      const order = new Map(jobs.map((j, i) => [`${j.screen.id}\n${j.path}`, i]));
      const at = (e: Snapshot["entries"][number]) => order.get(`${e.screen}\n${e.path}`)!;
      const snapshot = Snapshot.parse({
        schemaVersion: SCHEMA_VERSION, tool: TOOL, snapshotId, title: o.title, startedAt, finishedAt: complete ? new Date().toISOString() : null, complete,
        site: sideOf(o.site), settings: settingsOf(browser, o), planned: jobs.length, entries: [...entries].sort((a, b) => at(a) - at(b)),
      });
      writeAtomic(join(o.out, "snapshot.json"), `${JSON.stringify(snapshot, null, 2)}\n`);
      return snapshot;
    };
    write(false);
    const site = liveSite(browser, o.site.address, { blockOutside: o.blockOutside, allow: o.allow, timeout: o.timeout });
    await each(jobs, async ({ path, notFound, screen, file }) => {
      const first = (await site.picture(path, screen, notFound))!;
      const repeats = first.png && first.settled ? await site.repeats(first, path, screen, notFound) : null;
      return () => {
        entries.push({ path, screen: screen.id, shot: toShot(o.out, file, first), notFound, repeats });
        return `${first.problem ? "no picture" : !first.settled || !repeats ? "moves     " : "saved     "}  ${path}  ${screen.id}${first.problem ? `  ${first.problem}` : ""}`;
      };
    });
    return write(!o.signal?.aborted);
  });
}

function notesOn(before: Site | Snapshot, after: Site): string[] {
  const saved = "entries" in before ? before : null;
  const code = saved ? saved.site.code : (before as Site).code;
  const notes: string[] = [];
  if (saved && !saved.complete) notes.push(`Saving the before pictures stopped early. ${saved.entries.length} of ${saved.planned} were saved.`);
  if (code?.uncommitted) notes.push("The code had uncommitted changes when the before pictures were taken. If the ticket's work had already started, these are not true before pictures.");
  if (code && after.code && code.commit === after.code.commit && !code.uncommitted && !after.code.uncommitted) notes.push("Git shows the same commit on both sides, so no code change is being tested.");
  if (new URL(saved ? saved.site.address : (before as Site).address.href).host !== after.address.host) notes.push("The two sites have different addresses. A page that prints its own address also shows up as a change.");
  if (saved) notes.push("Content that someone edited after the before pictures were saved also shows up as a change.");
  return notes;
}

export async function run(o: RunOptions): Promise<Evidence> {
  const snapshot = "saved" in o ? loadSnapshot(o.saved) : null;
  const look: Look = "saved" in o ? { screens: snapshot!.settings.screens, blockOutside: snapshot!.settings.blockOutside, allow: snapshot!.settings.allowedHosts } : o.look;
  const savedPages = [...new Map(snapshot?.entries.map((e) => [e.path, { path: e.path, afterPath: e.path, notFound: e.notFound }])).values()];
  const targets: Planned[] = o.plan ? planTargets(o.plan, o.reach ?? "affected", savedPages) : (o.targets ?? savedPages).map((t) => ({ ...t, plan: null }));
  if (!targets.length) throw new InputError(o.plan ? "Blast Radius found no page that this change can affect, so there is nothing to compare. To check every saved page anyway, use --saved with --every-saved-page" : "There are no pages to compare");
  return withBrowser(o, async (browser, each) => {
    const settings = settingsOf(browser, look);
    for (const key of ["browser", "platform"] as const) {
      if (snapshot && snapshot.settings[key] !== settings[key]) {
        throw new InputError(`The before pictures were taken with ${snapshot.settings[key]}, and this computer has ${settings[key]}. Different browsers draw pages differently, so the comparison would show false changes. Use the same browser, or save the before pictures again from the old version`);
      }
    }
    emptyFolder(o.out);
    const results: Result[] = targets.flatMap((t) => look.screens.map((s) => ({ t, s }))).map(({ t, s }, i) => ({
      id: `c${String(i + 1).padStart(3, "0")}`, path: t.path, afterPath: t.afterPath, screen: s.id, plan: t.plan, outcome: "not-run" as const, slight: false,
      reason: "The run stopped before this comparison.", metrics: null, regions: [], diff: null, before: null, after: null,
    }));
    const startedAt = new Date().toISOString();
    const runId = newId("dt", startedAt);
    const expected404 = new Set(targets.filter((t) => t.notFound).map((t) => t.path));
    const beforeSide = "saved" in o ? { ...snapshot!.site, snapshot: { id: snapshot!.snapshotId, startedAt: snapshot!.startedAt } } : { ...sideOf(o.before), snapshot: null };
    const known = new Set(targets.map((t) => t.path));
    const write = (complete: boolean): Evidence => {
      const evidence = Evidence.parse({
        schemaVersion: SCHEMA_VERSION, tool: TOOL, runId, title: o.title, startedAt, finishedAt: complete ? new Date().toISOString() : null, complete,
        before: beforeSide,
        after: sideOf(o.after), settings: { ...settings, visibleThreshold: VISIBLE_THRESHOLD }, 
        plan: o.plan ? {
          analysisId: o.plan.analysisId, sha256: o.plan.sha256, ticket: o.plan.ticket, coverage: o.plan.coverage.status, unknowns: o.plan.coverage.unknowns, manualChecks: o.plan.manualChecks,
          notCompared: o.plan.notSelected.filter((p) => !known.has(p.path)).length,
        } : null,
        notes: [...(o.plan ? planNotes(o.plan, beforeSide.code, o.after.code, look.screens) : []), ...notesOn("saved" in o ? snapshot! : o.before, o.after)],
        counts: Object.fromEntries(Outcome.options.map((x) => [x, results.filter((r) => r.outcome === x).length])), results,
      });
      writeAtomic(join(o.out, "visual-evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
      writeAtomic(join(o.out, "report.html"), toHtml(evidence));
      if (o.plan) {
        writeAtomic(join(o.out, "checklist.md"), toChecklist(evidence, o.plan.report));
        if (o.plan.details !== null) writeAtomic(join(o.out, "details.md"), o.plan.details);
      }
      return evidence;
    };
    write(false);
    const options = { blockOutside: look.blockOutside, allow: look.allow, timeout: o.timeout };
    const before = "saved" in o ? savedPictures(o.saved, snapshot!) : liveSite(browser, o.before.address, options);
    const after = liveSite(browser, o.after.address, options);
    await each(results, async (r) => {
      const next = await compareOne(r, look.screens.find((s) => s.id === r.screen)!, before, after, o.out, expected404.has(r.path));
      return () => {
        Object.assign(r, next);
        return `${r.outcome.padEnd(11)} ${r.path}  ${r.screen}`;
      };
    });
    return write(!o.signal?.aborted);
  });
}

async function compareOne(r: Result, screen: Screen, before: Source, after: Source, out: string, notFound: boolean): Promise<Partial<Result>> {
  const [b, a] = await Promise.all([before.picture(r.path, screen, notFound), after.picture(r.afterPath, screen, notFound)]);
  const shots = { before: b && toShot(out, `images/${r.id}/before.png`, b), after: a && toShot(out, `images/${r.id}/after.png`, a) };
  if (!b) return { ...shots, outcome: "no-before", reason: `Nobody saved a before picture of this page, so nothing was compared.${a?.problem ? ` After: ${a.problem}.` : ""}` };
  const missing = judgeMissing(b, a!);
  if (missing || !b.png || !a?.png) return { ...shots, ...(missing ?? { outcome: "failed", reason: "There is no screenshot." }) };

  const c = compare(decode(b.png), decode(a.png));
  const settled = b.settled && a.settled;
  let repeats: { before: boolean | null; after: boolean | null } | null = null;
  let matchedLater = false;
  if (!c.identical && settled) {
    // Look at both sides again. A page that differs from itself cannot prove a change.
    const [x, y] = await Promise.all([before.repeats(b, r.path, screen, notFound), after.repeats(a, r.afterPath, screen, notFound)]);
    repeats = { before: x, after: y };
    for (let n = 0; x && y && isFaint(c.metrics) && n < FAINT_VISITS && !matchedLater; n++) {
      const again = await after.picture(r.afterPath, screen, notFound);
      matchedLater = again?.png != null && compare(decode(b.png), decode(again.png)).identical;
    }
  }
  let diff: string | null = null;
  if (!c.identical) writeAtomic(join(out, (diff = `images/${r.id}/difference.png`)), encode(c.diff));
  return { ...shots, ...judge(c, settled, repeats, matchedLater), metrics: c.metrics, regions: c.regions, diff };
}
