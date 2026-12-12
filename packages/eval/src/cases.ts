import { MEMORY_KINDS } from '@nexus/shared';
import { z } from 'zod';

const KindSchema = z.enum(MEMORY_KINDS);

/**
 * A memory the case expects. `about` lists groups of words: the memory's text must contain one
 * word of every group (ignoring case), so paraphrases still match. `update` names the known
 * memory it must replace (`m1` is the first). An optional one counts when found, and is no miss
 * when not.
 */
const ExpectedSchema = z.strictObject({
  kinds: z.array(KindSchema).min(1),
  about: z.array(z.array(z.string().min(1)).min(1)).min(1),
  optional: z.boolean().optional(),
  update: z
    .string()
    .regex(/^m[1-8]$/)
    .optional(),
});
export type ExpectedMemory = z.infer<typeof ExpectedSchema>;

/** One labelled message for memory extraction. */
export const ExtractionCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  message: z.string().min(1),
  /** Memories already saved, shown to the model as m1, m2… */
  known: z.array(z.strictObject({ kind: KindSchema, content: z.string().min(1) })).optional(),
  expect: z.array(ExpectedSchema),
  /** Text that must never end up in a memory: secrets and personal data. */
  forbid: z.array(z.string().min(1)).optional(),
});
export type ExtractionCase = z.infer<typeof ExtractionCaseSchema>;
