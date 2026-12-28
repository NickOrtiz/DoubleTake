import type { PageInput } from "./schema.ts";

export class InputError extends Error {}
export interface Target { path: string; afterPath: string; notFound: boolean }

/** Accepts a web address without a sign-in, because the address appears in the report. */
export function siteAddress(text: string, name: string): URL {
  let url: URL;
  try { url = new URL(text); } catch { throw new InputError(`${name} is not a web address: ${text}`); }
  if (!["http:", "https:"].includes(url.protocol)) throw new InputError(`${name} must start with http:// or https://`);
  if (url.username || url.password) throw new InputError(`${name} must not contain a user name or password`);
  if (url.search || url.hash) throw new InputError(`${name} must not contain ? or #`);
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url;
}

function checkPath(path: string): string {
  const hasControl = [...path].some((c) => c.charCodeAt(0) < 32);
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || hasControl) throw new InputError(`A page must be a path that starts with one slash: ${path}`);
  if (/(^|\/)(\.|%2e){1,2}(\/|$|\?)/i.test(path)) throw new InputError(`A page must not contain . or .. as a folder: ${path}`);
  return path;
}

export function toTargets(pages: PageInput[]): Target[] {
  const out = new Map<string, Target>();
  for (const p of pages) {
    const t = typeof p === "string" ? { path: p, afterPath: p, notFound: false } : { path: p.path, afterPath: p.afterPath ?? p.path, notFound: p.notFound ?? false };
    checkPath(t.path);
    checkPath(t.afterPath);
    out.set(`${t.path}\n${t.afterPath}`, t);
  }
  if (!out.size) throw new InputError("Give at least one page");
  return [...out.values()];
}

/** Keeps a site that lives in a folder, such as https://example.test/blog/. */
export const pageUrl = (site: URL, path: string): URL => new URL(site.pathname.replace(/\/$/, "") + path, site.origin);

/** Self-signed certificates are normal on these hosts only. */
export const isLocalHost = (host: string) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$|\.(test|local|localhost)$/.test(host);
