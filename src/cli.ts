#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ZodError, z } from "zod";
import { PagesFile } from "./core/schema.ts";
import { InputError, siteAddress, toTargets } from "./core/targets.ts";
import { run } from "./io/run.ts";

const HELP = `Double Take photographs two versions of a website and shows what really changed.

double-take compare --before <address> --after <address> --out <new folder> (--page <path>... | --pages <file.json>)

  --page <path>            A page, such as /about/. Repeat it for more pages
  --pages <file.json>      A list, such as ["/", "/about/", {"path": "/old/", "afterPath": "/new/"}]
  --widths <list>          Screen widths. Default: 390,1280
  --title <text>           A title for the report, such as a ticket number
  --before-version <text>  Which code the before site runs. Double Take does not check it
  --after-version <text>   Which code the after site runs. Double Take does not check it
  --block-outside          Do not load content from other sites, such as videos and chat. The report lists them
  --allow <host>           With --block-outside, still load from this host, such as the site's own image server. Repeatable
  --concurrency <n>        Comparisons at the same time, 1 to 8. Default: 3
  --timeout <seconds>      Limit for each page. Default: 30

Exit codes: 0 finished, even if pages changed. 1 some pages have no certain result. 2 the input is not valid.
`;

const whole = (name: string, min: number, max: number) => (text: string) => {
  const n = Number(text);
  if (!Number.isInteger(n) || n < min || n > max) throw new InputError(`${name} must be a whole number from ${min} to ${max}, not "${text}"`);
  return n;
};

async function main(): Promise<number> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      before: { type: "string" }, after: { type: "string" }, out: { type: "string" }, page: { type: "string", multiple: true }, pages: { type: "string" },
      widths: { type: "string", default: "390,1280" }, title: { type: "string" }, "before-version": { type: "string" }, "after-version": { type: "string" },
      "block-outside": { type: "boolean", default: false }, allow: { type: "string", multiple: true, default: [] }, concurrency: { type: "string", default: "3" }, timeout: { type: "string", default: "30" }, help: { type: "boolean", short: "h" },
    },
  });
  if (v.help || !positionals.length) {
    process.stdout.write(HELP);
    return v.help ? 0 : 2;
  }
  if (positionals.join(" ") !== "compare") throw new InputError(`Unknown command: ${positionals.join(" ")}`);
  const need = (x: string | undefined, name: string) => { if (!x) throw new InputError(`${name} is required`); return x; };
  const list = v.pages ? PagesFile.parse(JSON.parse(readFileSync(v.pages, "utf8"))) : [];
  const widths = [...new Set(v.widths.split(",").map(whole("--widths", 240, 3840)))];
  const name = (w: number) => (w < 600 ? "phone" : w < 1024 ? "tablet" : "desktop");
  const screens = widths.map((w) => ({ id: widths.filter((x) => name(x) === name(w)).length > 1 ? `${name(w)}-${w}` : name(w), width: w, height: w < 600 ? 844 : 900 }));
  const host = (h: string) => { if (!/^[a-z0-9.-]+$/i.test(h)) throw new InputError(`--allow needs a host name, such as images.example.com, not "${h}"`); return h.toLowerCase(); };
  if (v.allow.length && !v["block-outside"]) throw new InputError("--allow only works with --block-outside");
  const options = {
    before: siteAddress(need(v.before, "--before"), "--before"), after: siteAddress(need(v.after, "--after"), "--after"), targets: toTargets([...list, ...(v.page ?? [])]),
    screens, out: resolve(need(v.out, "--out")), title: v.title ?? null, beforeVersion: v["before-version"] ?? null, afterVersion: v["after-version"] ?? null,
    blockOutside: v["block-outside"], allow: v.allow.map(host), concurrency: whole("--concurrency", 1, 8)(v.concurrency), timeout: whole("--timeout", 1, 300)(v.timeout) * 1000,
  };
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  const e = await run({ ...options, signal: stop.signal, log: (line) => process.stderr.write(`${line}\n`) });
  const c = e.counts;
  process.stdout.write(`${e.complete ? "" : "The run did not finish.\n"}${Object.entries(c).filter(([, n]) => n).map(([k, n]) => `${k}: ${n}`).join(", ")}\n${join(options.out, "report.html")}\n`);
  return !e.complete || c.failed || c.unsteady || c["not-run"] ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }, (error) => {
  const badInput = error instanceof InputError || error instanceof ZodError || error instanceof SyntaxError || error.code === "ENOENT" || String(error.code).startsWith("ERR_PARSE_ARGS");
  process.stderr.write(`${error instanceof ZodError ? z.prettifyError(error) : error.message}\n`);
  process.exitCode = badInput ? 2 : 1;
});
