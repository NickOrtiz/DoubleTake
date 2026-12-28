import { z } from "zod";

export const SCHEMA_VERSION = "0.1";
const Size = z.object({ width: z.number().int(), height: z.number().int() });
const Span = z.object({ top: z.number().int(), height: z.number().int() }).nullable();

export const Outcome = z.enum(["unchanged", "changed", "unsteady", "only-before", "only-after", "failed", "not-run"]);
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

const Side = z.object({ address: z.string(), version: z.string().nullable().describe("Given by the person who ran the tool. Not checked") });
export const Evidence = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  tool: z.string(),
  runId: z.string(),
  title: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  complete: z.boolean(),
  before: Side,
  after: Side,
  settings: z.object({
    browser: z.string(), platform: z.string(), locale: z.string(), timezone: z.string(), colorScheme: z.string(), reducedMotion: z.boolean(), blockOutside: z.boolean(), allowedHosts: z.array(z.string()),
    visibleThreshold: z.number(), screens: z.array(z.object({ id: z.string(), width: z.number().int(), height: z.number().int() })),
  }),
  counts: z.record(Outcome, z.number().int()),
  results: z.array(Result),
}).refine((e) => Outcome.options.every((o) => e.counts[o] === e.results.filter((r) => r.outcome === o).length), "The counts do not match the results");
export type Evidence = z.infer<typeof Evidence>;

/** One page to photograph. afterPath is for a page whose address changed. */
export const PageInput = z.union([z.string(), z.strictObject({ path: z.string(), afterPath: z.string().optional() })]);
export const PagesFile = z.union([z.array(PageInput), z.strictObject({ pages: z.array(PageInput) }).transform((f) => f.pages)]);
export type PageInput = z.infer<typeof PageInput>;
