import { z } from "zod";

export const SCHEMA_VERSION = "0.2";
const Size = z.object({ width: z.number().int(), height: z.number().int() });
const Span = z.object({ top: z.number().int(), height: z.number().int() }).nullable();

export const Outcome = z.enum(["unchanged", "changed", "unsteady", "only-before", "only-after", "no-before", "failed", "not-run"]);
export type Outcome = z.infer<typeof Outcome>;

export const Metrics = z.object({
  changedPixels: z.number().int().describe("Every pixel that differs, however slightly"),
  visiblePixels: z.number().int().describe("Pixels that differ enough to see, without font smoothing"),
  comparedPixels: z.number().int(),
  addedRows: z.number().int(),
  removedRows: z.number().int(),
  before: Size,
  after: Size,
});
export type Metrics = z.infer<typeof Metrics>;

export const Region = z.object({ before: Span, after: Span });
export type Region = z.infer<typeof Region>;

export const Shot = z.object({
  url: z.string(),
  takenAt: z.string(),
  httpStatus: z.number().int().nullable(),
  problem: z.string().nullable().describe("Why there is no usable screenshot"),
  image: z.object({ file: z.string(), sha256: z.string(), width: z.number().int(), height: z.number().int() }).nullable(),
  settled: z.boolean().describe("Two screenshots in a row were identical"),
  shotsTaken: z.number().int(),
  warnings: z.array(z.string()),
  blockedHosts: z.array(z.string()),
});
export type Shot = z.infer<typeof Shot>;

export const Result = z.object({
  id: z.string(),
  path: z.string(),
  afterPath: z.string(),
  screen: z.string(),
  outcome: Outcome,
  slight: z.boolean().describe("Pixels differ, but too little to see easily"),
  reason: z.string(),
  metrics: Metrics.nullable().describe("null when nothing was compared. Never zero as a placeholder"),
  regions: z.array(Region),
  diff: z.string().nullable(),
  before: Shot.nullable(),
  after: Shot.nullable(),
});
export type Result = z.infer<typeof Result>;

/** What Git says about a folder. It does not prove that the website runs this code. */
export const Code = z.object({ commit: z.string(), uncommitted: z.boolean() });
export type Code = z.infer<typeof Code>;

const Side = z.object({
  address: z.string(),
  version: z.string().nullable().describe("Given by the person who ran the tool. Not checked"),
  code: Code.nullable(),
});
const Settings = z.object({
  browser: z.string(), platform: z.string(), locale: z.string(), timezone: z.string(), colorScheme: z.string(), reducedMotion: z.boolean(),
  blockOutside: z.boolean(), allowedHosts: z.array(z.string()), screens: z.array(z.object({ id: z.string(), width: z.number().int(), height: z.number().int() })),
});
export type Settings = z.infer<typeof Settings>;

/** Pictures of one version of a site, for a later comparison. It is written once and never changed. */
export const Snapshot = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  tool: z.string(),
  snapshotId: z.string(),
  title: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  complete: z.boolean(),
  site: Side,
  settings: Settings,
  planned: z.number().int().describe("Pictures that the run set out to take"),
  entries: z.array(z.object({
    path: z.string(),
    screen: z.string(),
    shot: Shot,
    repeats: z.boolean().nullable().describe("A second visit looked identical. null when there was no usable second visit"),
  })),
});
export type Snapshot = z.infer<typeof Snapshot>;

export const Evidence = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  tool: z.string(),
  runId: z.string(),
  title: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  complete: z.boolean(),
  before: Side.extend({ snapshot: z.object({ id: z.string(), startedAt: z.string() }).nullable().describe("Set when the pictures were saved earlier") }),
  after: Side,
  settings: Settings.extend({ visibleThreshold: z.number() }),
  notes: z.array(z.string()).describe("Reasons to be careful with the whole run"),
  counts: z.record(Outcome, z.number().int()),
  results: z.array(Result),
}).refine((e) => Outcome.options.every((o) => e.counts[o] === e.results.filter((r) => r.outcome === o).length), "The counts do not match the results");
export type Evidence = z.infer<typeof Evidence>;

/** One page to photograph. afterPath is for a page whose address changed. */
export const PageInput = z.union([z.string(), z.strictObject({ path: z.string(), afterPath: z.string().optional() })]);
export const PagesFile = z.union([z.array(PageInput), z.strictObject({ pages: z.array(PageInput) }).transform((f) => f.pages)]);
export type PageInput = z.infer<typeof PageInput>;
