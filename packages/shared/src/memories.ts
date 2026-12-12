import { z } from 'zod';

/** What a memory is (DATABASE_DESIGN §3.3). */
export const MEMORY_KINDS = ['preference', 'fact', 'episodic', 'instruction'] as const;
export const MemoryKindSchema = z.enum(MEMORY_KINDS);
export type MemoryKind = z.infer<typeof MemoryKindSchema>;

/** A memory an answer used, as the answer lists it ("memory used"). */
export const UsedMemorySchema = z.object({
  id: z.uuid(),
  kind: MemoryKindSchema,
  content: z.string(),
});
export type UsedMemory = z.infer<typeof UsedMemorySchema>;

/** Memories one person may keep (DATABASE_DESIGN §8). */
export const MEMORY_LIMIT = 500;

/** A saved memory, as the memory manager lists it. */
export const MemoryItemSchema = z.object({
  id: z.uuid(),
  kind: MemoryKindSchema,
  content: z.string(),
  /** Pinned by the user: always considered, never fades. */
  pinned: z.boolean(),
  createdAt: z.iso.datetime(),
  /** When an answer last used it, if ever. */
  lastUsedAt: z.iso.datetime().nullable(),
  /** How many answers have used it. */
  uses: z.number().int().nonnegative(),
  /** When it expires (episodic memories), if ever. */
  expiresAt: z.iso.datetime().nullable(),
});
export type MemoryItem = z.infer<typeof MemoryItemSchema>;

/** Everything the user's memory holds now, newest first, pinned ones before the rest. */
export const MemoryListSchema = z.object({
  memories: z.array(MemoryItemSchema),
  /** The most a person may keep. */
  limit: z.number().int().positive(),
});
export type MemoryList = z.infer<typeof MemoryListSchema>;

/** PATCH body: a memory's new text, kind or pin. A new text is checked like any memory. */
export const MemoryPatchSchema = z
  .strictObject({
    content: z.string().trim().min(1).max(500).optional(),
    kind: MemoryKindSchema.optional(),
    pinned: z.boolean().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, 'Send at least one field to change.');
export type MemoryPatch = z.infer<typeof MemoryPatchSchema>;

/** What forgetting everything did. */
export const ForgottenSchema = z.object({ forgotten: z.number().int().nonnegative() });
export type Forgotten = z.infer<typeof ForgottenSchema>;
