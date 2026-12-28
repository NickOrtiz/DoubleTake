import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { type Plan, parseImpact, parsePlan } from "../core/plan.ts";
import { sha256 } from "./png.ts";

/** Reads a verification plan and the reports that Blast Radius wrote next to it. It changes none of them. */
export function loadPlan(file: string): Plan {
  const data = readFileSync(file);
  const plan = parsePlan(JSON.parse(data.toString()));
  const near = (name: string): string | null => {
    try { return readFileSync(join(dirname(file), basename(name)), "utf8"); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };
  const impact = near(plan.impactReport);
  return { ...plan, sha256: sha256(data), impact: impact === null ? null : parseImpact(JSON.parse(impact), plan.analysisId), report: near("report.md"), details: near("details.md") };
}
