import { z } from 'zod';

/*
 * The admin page (Phase 9): for administrators only, whose sign-in token says so. Every model
 * with its health and what is left of its free allowance, switching models off and on, each
 * model's error rate and latency, the database's size and the latest evaluations.
 */

/** The free plan's database size (Supabase): 500 MB. */
export const DATABASE_LIMIT_BYTES = 500 * 1024 * 1024;

/** The spans the call statistics cover, in days. */
export const ADMIN_STAT_DAYS = [1, 7, 30] as const;

/** A model in the registry, as the admin page shows it. */
export const AdminModelSchema = z.object({
  /** The registry id, `provider:model`. */
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  providerName: z.string(),
  /** Its provider's key is set up on this server: it can be called. */
  configured: z.boolean(),
  /** False once an administrator has switched it off. */
  enabled: z.boolean(),
  /** When it was last switched, off or on; null if never. */
  switchedAt: z.iso.datetime().nullable(),
  /** The circuit breaker: `open` after repeated failures, `half_open` while one call tests it. */
  breaker: z.enum(['closed', 'open', 'half_open']),
  /** The share of recent calls that succeeded, 0 to 1; null before any. */
  successRate: z.number().min(0).max(1).nullable(),
  /** Recent typical time to the first token; null before any call. */
  latencyMs: z.number().int().nonnegative().nullable(),
  /** The share of today's free allowance unused, 0 to 1 (shared by everyone). */
  headroom: z.number().min(0).max(1),
  /** Until when a used-up limit, or the provider, keeps it from answering. */
  exhaustedUntil: z.iso.datetime().nullable(),
});
export type AdminModel = z.infer<typeof AdminModelSchema>;

/** A model's calls over the span asked for: every purpose (answers, titles, embeddings…). */
export const AdminModelStatSchema = z.object({
  provider: z.string(),
  model: z.string(),
  requests: z.number().int().nonnegative(),
  /** Calls that failed: an outage, a limit or a timeout. */
  errors: z.number().int().nonnegative(),
  /** Of the calls that answered; null when none did. */
  p50LatencyMs: z.number().int().nonnegative().nullable(),
  p95LatencyMs: z.number().int().nonnegative().nullable(),
});
export type AdminModelStat = z.infer<typeof AdminModelStatSchema>;

/** A measure from an evaluation report, e.g. "Tasks that succeeded", "34/37 (91.9%)". */
export const EvaluationMeasureSchema = z.object({
  label: z.string(),
  value: z.string(),
});

/** The latest run of one evaluation (packages/eval/reports). */
export const EvaluationSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The day it ran, YYYY-MM-DD. */
  date: z.iso.date(),
  /** Its report in the repository, e.g. `packages/eval/reports/agent-tasks-2026-12-13.md`. */
  report: z.string(),
  measures: z.array(EvaluationMeasureSchema).min(1),
});
export type Evaluation = z.infer<typeof EvaluationSchema>;

/** Everything the admin page shows. */
export const AdminOverviewSchema = z.object({
  models: z.array(AdminModelSchema),
  /** The share of today's free allowance unused across the models, 0 to 1. */
  capacityLeft: z.number().min(0).max(1),
  stats: z.object({
    days: z.number().int().positive(),
    models: z.array(AdminModelStatSchema),
  }),
  database: z.object({
    bytes: z.number().int().nonnegative(),
    limitBytes: z.number().int().positive(),
  }),
  evaluations: z.array(EvaluationSchema),
});
export type AdminOverview = z.infer<typeof AdminOverviewSchema>;

/** Switches a model off or on. */
export const ModelSwitchSchema = z.strictObject({
  modelId: z.string().min(1).max(160),
  enabled: z.boolean(),
});
export type ModelSwitch = z.infer<typeof ModelSwitchSchema>;
