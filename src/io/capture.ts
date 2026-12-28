import type { Browser, BrowserContext } from "playwright";
import { isLocalHost } from "../core/targets.ts";

export const LOCALE = "en-US";
export const TIMEZONE = "UTC";
const MAX_SHOTS = 6;
const MAX_HEIGHT = 30_000;

export interface CaptureOptions { width: number; height: number; blockOutside: boolean; allow: string[]; timeout: number; notFound?: boolean }
export interface Capture {
  url: string; takenAt: string; httpStatus: number | null; problem: string | null; png: Buffer | null;
  settled: boolean; shotsTaken: number; warnings: string[]; blockedHosts: string[];
}

/** Runs in the page. Loads everything that waits for scrolling, then returns to the top. */
async function wakeUp(limit: number): Promise<{ height: number; broken: number; waiting: number }> {
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  document.querySelectorAll<HTMLImageElement>("img[loading=lazy]").forEach((i) => (i.loading = "eager"));
  const step = Math.max(300, innerHeight - 200);
  for (let y = 0; y < Math.min(document.documentElement.scrollHeight, limit); y += step) {
    scrollTo({ top: y, behavior: "instant" });
    await pause(40);
  }
  scrollTo({ top: 0, behavior: "instant" });
  const images = [...document.images].filter((i) => i.currentSrc || i.src);
  const loaded = Promise.all([document.fonts.ready, ...images.map((i) => i.complete || new Promise((r) => { i.addEventListener("load", r); i.addEventListener("error", r); }))]);
  await Promise.race([loaded, pause(5000)]);
  document.querySelectorAll("video").forEach((v) => { v.pause(); if (v.readyState > 0) v.currentTime = 0; });
  return { height: document.documentElement.scrollHeight, broken: images.filter((i) => i.complete && !i.naturalWidth).length, waiting: images.filter((i) => !i.complete).length };
}

/** Takes screenshots of one page until two in a row are identical. */
export async function capture(browser: Browser, url: URL, o: CaptureOptions): Promise<Capture> {
  const out: Capture = { url: url.href, takenAt: new Date().toISOString(), httpStatus: null, problem: null, png: null, settled: false, shotsTaken: 0, warnings: [], blockedHosts: [] };
  let context: BrowserContext | null = null;
  const blocked = new Set<string>();
  try {
    // This fails when someone stops the run at this moment, so it belongs inside the try.
    context = await browser.newContext({
      viewport: { width: o.width, height: o.height }, deviceScaleFactor: 1, locale: LOCALE, timezoneId: TIMEZONE, colorScheme: "light", reducedMotion: "reduce",
      ignoreHTTPSErrors: isLocalHost(url.hostname), serviceWorkers: "block", acceptDownloads: false,
    });
    if (o.blockOutside) {
      await context.route((u) => /^https?:$/.test(u.protocol) && u.hostname !== url.hostname && !o.allow.includes(u.hostname), (route) => {
        blocked.add(new URL(route.request().url()).hostname);
        return route.abort();
      });
    }
    const page = await context.newPage();
    page.on("dialog", (d) => void d.dismiss().catch(() => {}));
    page.setDefaultTimeout(o.timeout);
    let scriptErrors = 0;
    page.on("pageerror", () => scriptErrors++);

    const response = await page.goto(url.href, { waitUntil: "load", timeout: o.timeout });
    out.httpStatus = response?.status() ?? null;
    const landed = new URL(page.url());
    const plain = (p: string) => p.replace(/\/+$/, "");
    if (landed.hostname !== url.hostname) out.problem = `The page sends visitors to another site, ${landed.hostname}`;
    else if (plain(landed.pathname) !== plain(url.pathname)) out.problem = `The page sends visitors to ${landed.pathname}`;
    else if (!response || (response.status() >= 400 && !(o.notFound && response.status() === 404))) out.problem = `The server answered ${out.httpStatus ?? "nothing"}`;
    if (out.problem) return out;

    // A redirect made by a script can destroy the page while this runs, so the address is checked again below.
    const { height, broken, waiting } = await page.evaluate(wakeUp, MAX_HEIGHT);
    if (height > MAX_HEIGHT) {
      out.problem = `The page is ${height} pixels tall. The limit is ${MAX_HEIGHT}`;
      return out;
    }
    let last: Buffer | null = null;
    while (out.shotsTaken < MAX_SHOTS && !out.settled) {
      if (last) await page.waitForTimeout(250);
      const shot = await page.screenshot({ fullPage: true, animations: "disabled", caret: "hide", scale: "css", timeout: o.timeout });
      out.shotsTaken++;
      out.settled = last !== null && last.equals(shot);
      last = shot;
    }
    if (plain(new URL(page.url()).pathname) !== plain(url.pathname)) {
      out.problem = `A script on the page sends visitors to ${new URL(page.url()).pathname}`;
      return out;
    }
    out.png = last;
    if (broken) out.warnings.push(`${broken} ${broken === 1 ? "image" : "images"} did not load`);
    if (waiting) out.warnings.push(`${waiting} ${waiting === 1 ? "image was" : "images were"} still loading`);
    if (scriptErrors) out.warnings.push(`The page had ${scriptErrors} script ${scriptErrors === 1 ? "error" : "errors"}`);
  } catch (error) {
    out.problem = (error as Error).message.split("\n")[0]!.replace(/^page\.\w+: /, "");
  } finally {
    out.blockedHosts = [...blocked].sort();
    await context?.close().catch(() => {});
  }
  return out;
}
