import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { type Comparison, VISIBLE_THRESHOLD, compare } from "../core/compare.ts";
import { judge, judgeMissing } from "../core/judge.ts";
import { toHtml } from "../core/report.ts";
import { Evidence, Outcome, type Result, SCHEMA_VERSION, type Shot } from "../core/schema.ts";
import { InputError, type Target, pageUrl } from "../core/targets.ts";
import { type Capture, LOCALE, TIMEZONE, capture } from "./capture.ts";
import { decode, encode, sha256 } from "./png.ts";

export interface Screen { id: string; width: number; height: number }
export interface RunOptions {
  before: URL; after: URL; targets: Target[]; screens: Screen[]; out: string; title: string | null;
  beforeVersion: string | null; afterVersion: string | null; blockOutside: boolean; allow: string[]; concurrency: number; timeout: number; signal?: AbortSignal; log?: (line: string) => void;
}

function writeAtomic(file: string, data: string | Buffer) {
  writeFileSync(`${file}.tmp`, data);
  renameSync(`${file}.tmp`, file);
}

export async function run(o: RunOptions): Promise<Evidence> {
  mkdirSync(o.out, { recursive: true });
  if (readdirSync(o.out).length) throw new InputError(`${o.out} is not empty. Results are never overwritten. Choose a new folder`);

  const results: Result[] = o.targets.flatMap((t) => o.screens.map((s) => ({ t, s }))).map(({ t, s }, i) => ({
    id: `c${String(i + 1).padStart(3, "0")}`, path: t.path, afterPath: t.afterPath, screen: s.id, outcome: "not-run" as const, slight: false,
    reason: "The run stopped before this comparison.", metrics: null, regions: [], diff: null, before: null, after: null,
  }));
  const startedAt = new Date().toISOString();
  const runId = `dt-${startedAt.slice(0, 19).replace(/\D/g, "")}-${randomBytes(3).toString("hex")}`;
  // Playwright would end the program on Ctrl+C before the report is saved.
  const browser = await chromium.launch({ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });

  const save = (complete: boolean): Evidence => {
    const evidence = Evidence.parse({
      schemaVersion: SCHEMA_VERSION, tool: "double-take 0.1.0", runId, title: o.title, startedAt, finishedAt: complete ? new Date().toISOString() : null, complete,
      before: { address: o.before.href, version: o.beforeVersion }, after: { address: o.after.href, version: o.afterVersion },
      settings: {
        browser: `chromium ${browser.version()}`, platform: `${process.platform} ${process.arch}`, locale: LOCALE, timezone: TIMEZONE, colorScheme: "light", reducedMotion: true,
        blockOutside: o.blockOutside, allowedHosts: o.allow, visibleThreshold: VISIBLE_THRESHOLD, screens: o.screens,
      },
      counts: Object.fromEntries(Outcome.options.map((x) => [x, results.filter((r) => r.outcome === x).length])), results,
    });
    writeAtomic(join(o.out, "visual-evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
    writeAtomic(join(o.out, "report.html"), toHtml(evidence));
    return evidence;
  };

  const stop = () => void browser.close().catch(() => {});
  try {
    save(false);
    o.signal?.addEventListener("abort", stop, { once: true });
    const queue = [...results];
    let done = 0;
    const worker = async () => {
      for (let r = queue.shift(); r && !o.signal?.aborted; r = queue.shift()) {
        const screen = o.screens.find((s) => s.id === r.screen)!;
        const shoot = (side: "before" | "after") => capture(browser, pageUrl(o[side], side === "before" ? r.path : r.afterPath), { ...screen, blockOutside: o.blockOutside, allow: o.allow, timeout: o.timeout });
        const next = await compareOne(r, shoot, o.out);
        // A picture that was cut off by stopping the run is not a failed page.
        if (o.signal?.aborted) break;
        Object.assign(r, next);
        o.log?.(`${++done}/${results.length}  ${r.outcome.padEnd(11)} ${r.path}  ${r.screen}`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(o.concurrency, results.length) }, worker));
    return save(!o.signal?.aborted);
  } finally {
    o.signal?.removeEventListener("abort", stop);
    await browser.close().catch(() => {});
  }
}

async function compareOne(r: Result, shoot: (side: "before" | "after") => Promise<Capture>, out: string): Promise<Partial<Result>> {
  const folder = `images/${r.id}`;
  const keep = (name: string, data: Buffer) => {
    mkdirSync(join(out, folder), { recursive: true });
    writeAtomic(join(out, folder, name), data);
    return `${folder}/${name}`;
  };
  const toShot = (name: string, { png, ...c }: Capture): Shot => {
    if (!png) return { ...c, image: null };
    return { ...c, image: { file: keep(name, png), sha256: sha256(png), width: png.readUInt32BE(16), height: png.readUInt32BE(20) } };
  };
  const [b, a] = await Promise.all([shoot("before"), shoot("after")]);
  const [before, after] = [toShot("before.png", b), toShot("after.png", a)];
  const missing = judgeMissing(b, a);
  if (missing || !b.png || !a.png) return { ...(missing ?? { outcome: "failed", reason: "There is no screenshot." }), before, after };

  const c = compare(decode(b.png), decode(a.png));
  const settled = b.settled && a.settled;
  let noise: { before: Comparison | null; after: Comparison | null } | null = null;
  if (!c.identical && settled) {
    // Visit both sides again. A page that differs from itself cannot prove a change.
    const [b2, a2] = await Promise.all([shoot("before"), shoot("after")]);
    noise = { before: b2.png && compare(decode(b.png), decode(b2.png)), after: a2.png && compare(decode(a.png), decode(a2.png)) };
  }
  return { ...judge(c, settled, noise), metrics: c.metrics, regions: c.regions, diff: c.identical ? null : keep("difference.png", encode(c.diff)), before, after };
}
