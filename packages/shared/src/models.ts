import { z } from 'zod';

/**
 * How a model stands now, for the model picker (ARCHITECTURE §7):
 * - `ready`: it can answer.
 * - `limited`: a free limit is used up, or the provider asked NEXUS to wait, until `availableAt`.
 * - `unavailable`: it has been failing (its circuit breaker is open); NEXUS tries it again soon.
 */
export const ModelStatusSchema = z.enum(['ready', 'limited', 'unavailable']);
export type ModelStatus = z.infer<typeof ModelStatusSchema>;

/**
 * Why the user can't choose a model: it may train on prompts, and they haven't opted in, or
 * their region is one where it isn't offered (ADR-016); or an administrator switched it off.
 */
export const ModelBlockSchema = z.enum(['no_consent', 'region', 'switched_off']);
export type ModelBlock = z.infer<typeof ModelBlockSchema>;

/** A model NEXUS can call now, as the model picker shows it. */
export const ModelOptionSchema = z.object({
  /** The registry id, `provider:model`: what a conversation's `modelPreference` holds. */
  id: z.string(),
  /** Its short name, e.g. "gpt-oss-120b". */
  name: z.string(),
  provider: z.string(),
  /** The provider's name, e.g. "Groq". */
  providerName: z.string(),
  /** The most tokens it reads at once, prompt and answer together. */
  contextWindow: z.number().int().positive(),
  /** It can read images. */
  vision: z.boolean(),
  /** Its provider's free tier may use prompts for training (Gemini): it needs the user's opt-in. */
  mayTrain: z.boolean(),
  status: ModelStatusSchema,
  /** When a `limited` model can answer again, if known. */
  availableAt: z.iso.datetime().nullable(),
  /**
   * About how many typical answers it has left today, shared by everyone; null when its
   * limits are unknown or it has none.
   */
  answersLeft: z.number().int().nonnegative().nullable(),
  /** Set when the user may not choose it; null when they may. */
  blocked: ModelBlockSchema.nullable(),
});
export type ModelOption = z.infer<typeof ModelOptionSchema>;

/** The models the user can choose from, besides "Auto" (the router's choice). */
export const ModelListSchema = z.object({ models: z.array(ModelOptionSchema) });
export type ModelList = z.infer<typeof ModelListSchema>;

/** A conversation's or the user's choice: `auto` lets the router choose. */
export const AUTO_MODEL = 'auto';
