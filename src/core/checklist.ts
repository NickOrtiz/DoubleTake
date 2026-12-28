import type { Evidence, Outcome, Result } from "./schema.ts";

const MAX_LISTED = 10;
const WORDS: Record<Outcome, string> = {
  changed: "looks different", unsteady: "not certain, because the page moves or changes by itself", "only-before": "is missing now", "only-after": "is new", "no-before": "has no before picture",
  failed: "could not be compared", "not-run": "was not checked", unchanged: "looks the same",
};
/** Worst first. */
const ORDER: Outcome[] = ["only-before", "changed", "failed", "no-before", "not-run", "unsteady", "only-after", "unchanged"];
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const code = (path: string) => `\`${path.replace(/`/g, "%60")}\``;

export interface PageResult { path: string; results: Result[]; worst: Outcome }
export function byPage(e: Evidence): PageResult[] {
  const pages = new Map<string, Result[]>();
  for (const r of e.results) pages.set(r.path, [...(pages.get(r.path) ?? []), r]);
  return [...pages].map(([path, results]) => ({ path, results, worst: ORDER.find((o) => results.some((r) => r.outcome === o))! }));
}

/** The id of a page in report.html. */
export const anchor = (r: Result) => `page-${r.id}`;

function say(p: PageResult): string {
  const groups = ORDER.map((o) => ({ o, screens: p.results.filter((r) => r.outcome === o).map((r) => r.screen) })).filter((g) => g.screens.length);
  const text = groups.length === 1 ? WORDS[groups[0]!.o] : groups.map((g) => `${WORDS[g.o]} on ${g.screens.join(" and ")}`).join("; ");
  return `${p.worst === "unchanged" ? text : `**${text}**`}${p.worst === "unchanged" ? "" : ` ([pictures](report.html#${anchor(p.results[0]!)}))`}`;
}

/**
 * One checklist for QA: the pictures first, then the Blast Radius report with a result on each page.
 * It never ticks a box, because pictures do not test hover, the keyboard or how a feature works.
 */
export function toChecklist(e: Evidence, report: string | null): string {
  const pages = byPage(e);
  const find = new Map(pages.map((p) => [p.path, p]));
  const used = new Set<string>();
  const body = (report ?? "").split("\n").map((line) => {
    const m = line.match(/^- \[ \] `([^`]+)`(.*)$/);
    const p = m && find.get(m[1]!);
    if (!p) return line;
    used.add(p.path);
    return `${line.replace(/\.$/, "")}. Pictures: ${say(p)}.`;
  });
  const title = body[0]?.startsWith("# ") ? body.shift()! : `# QA check${e.title ? `: ${e.title}` : ""}`;

  const out = [title, "", "## What the pictures show", ""];
  const count = (o: Outcome) => pages.filter((p) => p.worst === o).length;
  const some = ORDER.filter(count).map((o) => `${count(o)} ${{ changed: "changed", unsteady: "not certain", "only-before": "missing", "only-after": "new", "no-before": "without a before picture", failed: "not compared", "not-run": "not checked", unchanged: "with no change" }[o]}`);
  out.push(`Double Take compared ${plural(pages.length, "page")} before and after the change: ${some.join(", ")}. [See the pictures](report.html).`, "");
  if (!e.complete) out.push("**The run did not finish, so some pages have no result.**", "");

  const show = (list: PageResult[], heading: string) => {
    if (!list.length) return;
    out.push(heading, "", ...list.slice(0, MAX_LISTED).map((p) => `- [ ] ${code(p.path)}: ${say(p)}`), "");
    if (list.length > MAX_LISTED) out.push(`${list.length - MAX_LISTED} more are in [the picture report](report.html).`, "");
  };
  const open = pages.filter((p) => !used.has(p.path) && p.worst !== "unchanged").sort((a, b) => ORDER.indexOf(a.worst) - ORDER.indexOf(b.worst) || a.path.localeCompare(b.path));
  const role = (p: PageResult) => p.results[0]!.plan?.role;
  const surprise = open.filter((p) => role(p) === "not-expected");
  const certain = (p: PageResult) => p.worst !== "unsteady";
  show(surprise.filter(certain), "**Blast Radius did not expect these pages to change.** Ask the engineer about them:");
  show(open.filter((p) => role(p) !== "not-expected" && certain(p)), "Also look at these pages. They are not on the list below:");
  const moving = open.filter((p) => !certain(p));
  if (moving.length) out.push(`${plural(moving.length, "other page")} ${moving.length === 1 ? "moves or changes" : "move or change"} by ${moving.length === 1 ? "itself" : "themselves"}, so the pictures prove nothing there: ${moving.slice(0, 5).map((p) => code(p.path)).join(", ")}${moving.length > 5 ? ` and ${moving.length - 5} more` : ""}.`, "");
  if (e.plan?.notCompared) out.push(`${plural(e.plan.notCompared, "other affected page")} ${e.plan.notCompared === 1 ? "was" : "were"} not photographed.`, "");
  if (e.notes.length) out.push("**Before you trust the pictures:**", "", ...e.notes.map((n) => `- ${n}`), "");
  if (report === null) out.push("The Blast Radius checklist was not next to its plan, so it is missing here.", "");

  const rest = body.join("\n").trim().replace("No tests were run.", "Double Take compared pictures of each full page as it first loads. No other tests were run.");
  return `${[...out, rest].join("\n").trimEnd()}\n`;
}
