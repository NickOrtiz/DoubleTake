import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright";
import { compare } from "../core/compare.ts";
import { Snapshot } from "../core/schema.ts";
import { InputError, pageUrl } from "../core/targets.ts";
import { type Capture, type CaptureOptions, capture } from "./capture.ts";
import { decode, sha256 } from "./png.ts";

export interface Screen { id: string; width: number; height: number }

/** Where the pictures of one side come from. */
export interface Source {
  /** null when no picture was ever saved for this page. */
  picture(path: string, screen: Screen, notFound: boolean): Promise<Capture | null>;
  /** Whether a second visit looks identical. null when that visit failed. */
  repeats(first: Capture, path: string, screen: Screen, notFound: boolean): Promise<boolean | null>;
}

export function liveSite(browser: Browser, site: URL, o: Omit<CaptureOptions, "width" | "height">): Source {
  const visit = (path: string, s: Screen, notFound: boolean) => capture(browser, pageUrl(site, path), { ...o, notFound, width: s.width, height: s.height });
  return {
    picture: visit,
    async repeats(first, path, screen, notFound) {
      const second = await visit(path, screen, notFound);
      return first.png && second.png ? first.png.equals(second.png) || compare(decode(first.png), decode(second.png)).identical : null;
    },
  };
}

export function loadSnapshot(folder: string): Snapshot {
  let text: string;
  try { text = readFileSync(join(folder, "snapshot.json"), "utf8"); } catch { throw new InputError(`${folder} has no saved pictures (snapshot.json is missing)`); }
  return Snapshot.parse(JSON.parse(text));
}

export function savedPictures(folder: string, snapshot: Snapshot): Source {
  const entries = new Map(snapshot.entries.map((e) => [`${e.screen}\n${e.path}`, e]));
  return {
    async picture(path, screen) {
      const e = entries.get(`${screen.id}\n${path}`);
      if (!e) return null;
      const { image, ...shot } = e.shot;
      if (!image) return { ...shot, png: null };
      let png: Buffer | null = null;
      try { png = readFileSync(join(folder, image.file)); } catch { /* reported below */ }
      if (!png) return { ...shot, png: null, problem: "The saved picture is missing from its folder" };
      if (sha256(png) !== image.sha256) return { ...shot, png: null, problem: "The saved picture changed after it was taken" };
      return { ...shot, png };
    },
    repeats: async (_, path, screen) => entries.get(`${screen.id}\n${path}`)?.repeats ?? null,
  };
}
