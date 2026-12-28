import { z } from "zod";
import type { Code, Result, Role } from "./schema.ts";
import { InputError, type Target, toTargets } from "./targets.ts";

/** The parts of a Blast Radius verification plan that Double Take uses. Blast Radius owns the format. */
export const PLAN_VERSION = "0.1";
const PlanFile = z.object({
  schemaVersion: z.string(),
  analysisId: z.string(),
  impactReport: z.string(),
  ticket: z.string().nullable(),
  baseline: z.object({ commit: z.string() }),
  candidate: z.object({ commit: z.string().nullable() }),
  viewports: z.array(z.object({ id: z.string(), width: z.number().int().min(240).max(3840), height: z.number().int().min(200).max(3000) })).min(1),
  targets: z.array(z.object({ id: z.string(), pageId: z.string(), path: z.string(), reason: z.enum(["affected", "sample"]), findingIds: z.array(z.string()) })),
  notSelected: z.array(z.object({ pageId: z.string(), path: z.string() })),
  manualChecks: z.array(z.object({ id: z.string(), findingIds: z.array(z.string()), surface: z.string(), description: z.string() })),
  coverage: z.object({ status: z.string(), unknowns: z.array(z.string()) }),
});
const ImpactFile = z.object({
  analysisId: z.string(),
  findings: z.array(z.object({ id: z.string(), area: z.string() })),
  affectedPages: z.array(z.object({ path: z.string(), findings: z.array(z.object({ findingId: z.string() })) })),
});
/** The page list that Blast Radius saves. */
const InventoryFile = z.object({ schemaVersion: z.string(), pages: z.array(z.object({ id: z.string(), path: z.string() })) });

export interface Plan extends z.infer<typeof PlanFile> {
  sha256: string;
  impact: z.infer<typeof ImpactFile> | null;
  /** The text of report.md and details.md next to the plan. */
  report: string | null;
  details: string | null;
}
/** listed: only the pages on the QA list. affected: every affected page. saved: also every other saved page. */
export type Reach = "listed" | "affected" | "saved";
export type Planned = Target & { plan: Result["plan"] };

function checkVersion(found: string, what: string) {
  if (found !== PLAN_VERSION) throw new InputError(`This ${what} has version ${found}. Double Take reads version ${PLAN_VERSION}`);
}
export function parsePlan(json: unknown): z.infer<typeof PlanFile> {
  checkVersion(z.object({ schemaVersion: z.string() }).parse(json).schemaVersion, "Blast Radius plan");
  return PlanFile.parse(json);
}
export function parseImpact(json: unknown, analysisId: string): z.infer<typeof ImpactFile> {
  const impact = ImpactFile.parse(json);
  if (impact.analysisId !== analysisId) throw new InputError("The Blast Radius plan and impact report come from different runs. Run Blast Radius again");
  return impact;
}
/** Blast Radius uses the id "404" for the page that tests the site's "page not found" template. */
const isNotFound = (pageId: string) => pageId === "404";
export function inventoryPages(json: unknown): Target[] {
  const file = InventoryFile.parse(json);
  checkVersion(file.schemaVersion, "Blast Radius inventory");
  return toTargets(file.pages.map((p) => ({ path: p.path, notFound: isNotFound(p.id) })));
}

export function planTargets(plan: Plan, reach: Reach, saved: Target[]): Planned[] {
  const area = new Map(plan.impact?.findings.map((f) => [f.id, f.area]));
  const areas = (ids: string[]) => [...new Set(ids.flatMap((id) => area.get(id) ?? []))];
  const out = new Map<string, Planned>();
  const add = (p: { pageId: string; path: string }, role: Role, targetId: string | null, findingIds: string[]) => {
    const [t] = toTargets([{ path: p.path, notFound: isNotFound(p.pageId) }]);
    if (!out.has(p.path)) out.set(p.path, { ...t!, plan: { role, targetId, findingIds, areas: areas(findingIds) } });
  };
  for (const t of plan.targets) add(t, t.reason === "sample" ? "sample" : "listed", t.id, t.findingIds);
  if (reach !== "listed") {
    const found = new Map(plan.impact?.affectedPages.map((p) => [p.path, p.findings.map((f) => f.findingId)]));
    for (const p of plan.notSelected) add(p, "same-code", null, found.get(p.path) ?? []);
  }
  if (reach === "saved") for (const t of saved) if (!out.has(t.path)) out.set(t.path, { ...t, plan: { role: "not-expected", targetId: null, findingIds: [], areas: [] } });
  return [...out.values()];
}

/** Checks that the pictures and the analysis are about the same change. */
export function planNotes(plan: Plan, before: Code | null, after: Code | null, screens: { width: number }[]): string[] {
  const notes: string[] = [];
  const short = (c: string) => c.slice(0, 8);
  if (!before || !after) notes.push("The code version of a side is not known, so nobody checked that the pictures show the change that Blast Radius studied.");
  if (before && before.commit !== plan.baseline.commit) notes.push(`Blast Radius compared from commit ${short(plan.baseline.commit)}, but the before pictures show commit ${short(before.commit)}. Other work can be mixed in.`);
  if (after && plan.candidate.commit && after.commit !== plan.candidate.commit) notes.push(`Blast Radius studied commit ${short(plan.candidate.commit)}, but the after pictures show commit ${short(after.commit)}. Run Blast Radius again.`);
  if (after && plan.candidate.commit && after.commit === plan.candidate.commit && after.uncommitted) notes.push("The after site has uncommitted changes that Blast Radius did not study.");
  const missing = plan.viewports.filter((v) => !screens.some((s) => s.width === v.width)).map((v) => v.width);
  if (missing.length) notes.push(`Blast Radius asked for screens ${missing.join(" and ")} pixels wide, and there are no pictures at that width.`);
  return notes;
}
