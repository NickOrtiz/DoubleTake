import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Browser, chromium } from "playwright";
import { VISIBLE_THRESHOLD, compare } from "../core/compare.ts";
import { isFaint, judge, judgeMissing } from "../core/judge.ts";
import { toHtml } from "../core/report.ts";
import { type Code, Evidence, Outcome, type Result, SCHEMA_VERSION, type Settings, type Shot, Snapshot } from "../core/schema.ts";
import { InputError, type Target } from "../core/targets.ts";
import { type Capture, LOCALE, TIMEZONE } from "./capture.ts";
import { decode, encode, sha256 } from "./png.ts";
import { type Screen, type Source, liveSite, loadSnapshot, savedPictures } from "./source.ts";

/** More visits to the new version when a difference is too faint to see. */
const FAINT_VISITS = 4;
const TOOL = "double-take 0.2.0";

interface Common { out: string; title: string | null; concurrency: number; timeout: number; signal?: AbortSignal; log?: (line: string) => void }
interface Look { screens: Screen[]; blockOutside: boolean; allow: string[] }
interface Site { address: URL; version: string | null; code: Code | null }
export interface SaveOptions extends Common, Look { site: Site; paths: string[] }
/** Saved pictures bring their own screens and blocking, so that both sides are taken the same way. */
export type RunOptions = Common & { after: Site; targets: Target[] | null } & ({ before: Site; look: Look } | { saved: string });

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
    const jobs = o.paths.flatMap((path) => o.screens.map((screen) => ({ path, screen }))).map((j, i) => ({ ...j, file: `images/s${String(i + 1).padStart(4, "0")}.png` }));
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
    await each(jobs, async ({ path, screen, file }) => {
      const first = (await site.picture(path, screen))!;
      const repeats = first.png && first.settled ? await site.repeats(first, path, screen) : null;
      return () => {
        entries.push({ path, screen: screen.id, shot: toShot(o.out, file, first), repeats });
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
  if (saved) notes.push("Content that someone edited after the before pictures were saved also shows up as a change.");
  return notes;
}

export async function run(o: RunOptions): Promise<Evidence> {
  const snapshot = "saved" in o ? loadSnapshot(o.saved) : null;
  const look: Look = "saved" in o ? { screens: snapshot!.settings.screens, blockOutside: snapshot!.settings.blockOutside, allow: snapshot!.settings.allowedHosts } : o.look;
  const targets = o.targets ?? [...new Set(snapshot!.entries.map((e) => e.path))].map((path) => ({ path, afterPath: path }));
  if (!targets.length) throw new InputError("There are no pages to compare");
  return withBrowser(o, async (browser, each) => {
    const settings = settingsOf(browser, look);
    for (const key of ["browser", "platform"] as const) {
      if (snapshot && snapshot.settings[key] !== settings[key]) {
        throw new InputError(`The before pictures were taken with ${snapshot.settings[key]}, and this computer has ${settings[key]}. Different browsers draw pages differently, so the comparison would show false changes. Use the same browser, or save the before pictures again from the old version`);
      }
    }
    emptyFolder(o.out);
    const results: Result[] = targets.flatMap((t) => look.screens.map((s) => ({ t, s }))).map(({ t, s }, i) => ({
      id: `c${String(i + 1).padStart(3, "0")}`, path: t.path, afterPath: t.afterPath, screen: s.id, outcome: "not-run" as const, slight: false,
      reason: "The run stopped before this comparison.", metrics: null, regions: [], diff: null, before: null, after: null,
    }));
    const startedAt = new Date().toISOString();
    const runId = newId("dt", startedAt);
    const write = (complete: boolean): Evidence => {
      const evidence = Evidence.parse({
        schemaVersion: SCHEMA_VERSION, tool: TOOL, runId, title: o.title, startedAt, finishedAt: complete ? new Date().toISOString() : null, complete,
        before: "saved" in o ? { ...snapshot!.site, snapshot: { id: snapshot!.snapshotId, startedAt: snapshot!.startedAt } } : { ...sideOf(o.before), snapshot: null },
        after: sideOf(o.after), settings: { ...settings, visibleThreshold: VISIBLE_THRESHOLD }, notes: notesOn("saved" in o ? snapshot! : o.before, o.after),
        counts: Object.fromEntries(Outcome.options.map((x) => [x, results.filter((r) => r.outcome === x).length])), results,
      });
      writeAtomic(join(o.out, "visual-evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
      writeAtomic(join(o.out, "report.html"), toHtml(evidence));
      return evidence;
    };
    write(false);
    const options = { blockOutside: look.blockOutside, allow: look.allow, timeout: o.timeout };
    const before = "saved" in o ? savedPictures(o.saved, snapshot!) : liveSite(browser, o.before.address, options);
    const after = liveSite(browser, o.after.address, options);
    await each(results, async (r) => {
      const next = await compareOne(r, look.screens.find((s) => s.id === r.screen)!, before, after, o.out);
      return () => {
        Object.assign(r, next);
        return `${r.outcome.padEnd(11)} ${r.path}  ${r.screen}`;
      };
    });
    return write(!o.signal?.aborted);
  });
}

async function compareOne(r: Result, screen: Screen, before: Source, after: Source, out: string): Promise<Partial<Result>> {
  const [b, a] = await Promise.all([before.picture(r.path, screen), after.picture(r.afterPath, screen)]);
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
    const [x, y] = await Promise.all([before.repeats(b, r.path, screen), after.repeats(a, r.afterPath, screen)]);
    repeats = { before: x, after: y };
    for (let n = 0; x && y && isFaint(c.metrics) && n < FAINT_VISITS && !matchedLater; n++) {
      const again = await after.picture(r.afterPath, screen);
      matchedLater = again?.png != null && compare(decode(b.png), decode(again.png)).identical;
    }
  }
  let diff: string | null = null;
  if (!c.identical) writeAtomic(join(out, (diff = `images/${r.id}/difference.png`)), encode(c.diff));
  return { ...shots, ...judge(c, settled, repeats, matchedLater), metrics: c.metrics, regions: c.regions, diff };
}
