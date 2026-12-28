#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ZodError, z } from "zod";
import { PagesFile } from "./core/schema.ts";
import { InputError, siteAddress, toTargets } from "./core/targets.ts";
import { inventoryPages } from "./core/plan.ts";
import { readCode } from "./io/code.ts";
import { loadPlan } from "./io/plan.ts";
import { run, save } from "./io/run.ts";

const HELP = `Double Take photographs two versions of a website and shows what really changed.

Compare two running sites:
  double-take compare --before <address> --after <address> --out <new folder> <pages>

Save pictures now, and compare later:
  double-take save --site <address> --out <new folder> <pages>
  double-take compare --saved <folder> --after <address> --out <new folder> [<pages>]

Check the pages that Blast Radius lists, and add the results to its QA checklist:
  double-take compare --plan <verification-plan.json> (--saved <folder> | --before <address>) --after <address> --out <new folder>

Pages
  --page <path>            A page, such as /about/. Repeat it for more pages
  --pages <file.json>      A list, such as ["/", "/about/", {"path": "/old/", "afterPath": "/new/"}]
  --inventory <file>       Every page in a Blast Radius inventory.json. Useful with save
                           With --saved, leave all three out to compare every saved page
  --plan <file>            Every page that Blast Radius says a change can affect
  --listed-only            With --plan, only the pages on the QA list
  --every-saved-page       With --plan and --saved, also every other saved page, to find changes that nobody expected

How to take the pictures. With --saved, these come from the saved pictures
  --widths <list>          Screen widths. Default: 390,1280
  --block-outside          Do not load content from other sites, such as videos and chat. The report lists them
  --allow <host>           With --block-outside, still load from this host, such as the site's own image server. Repeatable

What the report says
  --title <text>           A title, such as a ticket number
  --repo <folder>          save: the site's Git folder. Records its commit
  --before-repo <folder>   compare: the before site's Git folder
  --after-repo <folder>    compare: the after site's Git folder
  --version <text>         save: a note about the version. --before-version and --after-version do this for compare

  --concurrency <n>        Pages at the same time, 1 to 8. Default: 3
  --timeout <seconds>      Limit for each page. Default: 30

Exit codes: 0 finished, even if pages changed. 1 some pages have no certain result. 2 the input is not valid.
`;

const whole = (name: string, min: number, max: number) => (text: string) => {
  const n = Number(text);
  if (!Number.isInteger(n) || n < min || n > max) throw new InputError(`${name} must be a whole number from ${min} to ${max}, not "${text}"`);
  return n;
};

const string = { type: "string" } as const;
const many = { type: "string", multiple: true } as const;
const ONLY = {
  save: ["site", "repo", "version"],
  compare: ["before", "after", "saved", "before-repo", "after-repo", "before-version", "after-version", "plan", "listed-only", "every-saved-page"],
};

async function main(): Promise<number> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      site: string, repo: string, version: string, before: string, after: string, saved: string, "before-repo": string, "after-repo": string, "before-version": string, "after-version": string,
      out: string, page: many, pages: string, inventory: string, plan: string, "listed-only": { type: "boolean" }, "every-saved-page": { type: "boolean" }, widths: string, title: string, "block-outside": { type: "boolean" }, allow: many,
      concurrency: { type: "string", default: "3" }, timeout: { type: "string", default: "30" }, help: { type: "boolean", short: "h" },
    },
  });
  if (v.help || !positionals.length) {
    process.stdout.write(HELP);
    return v.help ? 0 : 2;
  }
  const command = positionals.join(" ");
  if (command !== "save" && command !== "compare") throw new InputError(`Unknown command: ${command}`);
  const refuse = (names: string[], why: string) => { for (const n of names) if (n in v) throw new InputError(`--${n} ${why}`); };
  refuse(ONLY[command === "save" ? "compare" : "save"], `does not work with "${command}"`);
  const need = (x: string | undefined, name: string) => { if (!x) throw new InputError(`${name} is required`); return x; };
  const code = (folder: string | undefined) => (folder ? readCode(folder) : null);

  const look = (fromPlan = [390, 1280]) => {
    const widths = [...new Set(v.widths ? v.widths.split(",").map(whole("--widths", 240, 3840)) : fromPlan)];
    const name = (w: number) => (w < 600 ? "phone" : w < 1024 ? "tablet" : "desktop");
    const host = (h: string) => { if (!/^[a-z0-9.-]+$/i.test(h)) throw new InputError(`--allow needs a host name, such as images.example.com, not "${h}"`); return h.toLowerCase(); };
    if (v.allow && !v["block-outside"]) throw new InputError("--allow only works with --block-outside");
    return {
      screens: widths.map((w) => ({ id: widths.filter((x) => name(x) === name(w)).length > 1 ? `${name(w)}-${w}` : name(w), width: w, height: w < 600 ? 844 : 900 })),
      blockOutside: v["block-outside"] ?? false, allow: (v.allow ?? []).map(host),
    };
  };
  const read = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
  const targets = () => toTargets([...(v.inventory ? inventoryPages(read(v.inventory)) : []), ...(v.pages ? PagesFile.parse(read(v.pages)) : []), ...(v.page ?? [])]);
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  const common = {
    title: v.title ?? null, concurrency: whole("--concurrency", 1, 8)(v.concurrency), timeout: whole("--timeout", 1, 300)(v.timeout) * 1000,
    signal: stop.signal, log: (line: string) => void process.stderr.write(`${line}\n`),
  };

  if (command === "save") {
    const site = { address: siteAddress(need(v.site, "--site"), "--site"), version: v.version ?? null, code: code(v.repo) };
    const pages = [...new Map(targets().map((t) => [t.path, t])).values()];
    const out = resolve(need(v.out, "--out"));
    if (site.code?.uncommitted) process.stderr.write("Warning: this code has uncommitted changes. If the ticket's work has already started, these are not true before pictures.\n");
    const s = await save({ ...common, ...look(), site, targets: pages, out });
    const none = s.entries.filter((e) => !e.shot.image).length;
    const moving = s.entries.filter((e) => e.shot.image && !(e.shot.settled && e.repeats)).length;
    process.stdout.write(`${s.complete ? "" : "Saving did not finish.\n"}${s.entries.length - none} of ${s.planned} pictures saved${none ? `, ${none} without a picture` : ""}${moving ? `, ${moving} that move or change by themselves` : ""}\n${out}\n`);
    return !s.complete || none ? 1 : 0;
  }

  const after = { address: siteAddress(need(v.after, "--after"), "--after"), version: v["after-version"] ?? null, code: code(v["after-repo"]) };
  const out = resolve(need(v.out, "--out"));
  if (v.plan) refuse(["page", "pages", "inventory"], "does not work with --plan. The plan already names the pages");
  else refuse(["listed-only", "every-saved-page"], "needs --plan");
  if (v["every-saved-page"] && !v.saved) throw new InputError("--every-saved-page needs --saved");
  if (v["every-saved-page"] && v["listed-only"]) throw new InputError("Use --listed-only or --every-saved-page, not both");
  const plan = v.plan ? loadPlan(v.plan) : undefined;
  const planned = plan && { plan, reach: v["listed-only"] ? "listed" as const : v["every-saved-page"] ? "saved" as const : "affected" as const, title: v.title ?? plan.ticket };
  let options: Parameters<typeof run>[0];
  if (v.saved) {
    refuse(["before", "before-repo", "before-version", "widths", "block-outside", "allow"], "does not work with --saved. The saved pictures already decide it");
    options = { ...common, after, out, saved: resolve(v.saved), targets: v.page || v.pages || v.inventory ? targets() : null, ...planned };
  } else {
    if (!v.before) throw new InputError("Give --before <address>, or --saved <folder>");
    options = { ...common, after, out, before: { address: siteAddress(v.before, "--before"), version: v["before-version"] ?? null, code: code(v["before-repo"]) }, look: look(plan?.viewports.map((s) => s.width)), targets: plan ? null : targets(), ...planned };
  }
  const e = await run(options);
  const c = e.counts;
  process.stdout.write(`${e.complete ? "" : "The run did not finish.\n"}${Object.entries(c).filter(([, n]) => n).map(([k, n]) => `${k}: ${n}`).join(", ")}\n${plan ? `${join(out, "checklist.md")}\n` : ""}${join(out, "report.html")}\n`);
  return !e.complete || c.failed || c.unsteady || c["not-run"] || c["no-before"] ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }, (error) => {
  const badInput = error instanceof InputError || error instanceof ZodError || error instanceof SyntaxError || error.code === "ENOENT" || String(error.code).startsWith("ERR_PARSE_ARGS");
  process.stderr.write(`${error instanceof ZodError ? z.prettifyError(error) : error.message}\n`);
  process.exitCode = badInput ? 2 : 1;
});
