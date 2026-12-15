import { z } from 'zod';

// ── Projects (/api/v1/projects) ─────────────────────────────────────────────────────────────

/** Projects one person may make. */
export const PROJECT_LIMIT = 50;
export const PROJECT_NAME_MAX_CHARS = 120;

/** The chat list's choice for chats in no project. */
export const PERSONAL = 'personal';

const NAME = z
  .string()
  .refine((value) => !/\p{Cc}/u.test(value), 'Remove control characters.')
  .pipe(z.string().trim().min(1).max(PROJECT_NAME_MAX_CHARS));

/** A named group of chats. Chats in no project are the user's Personal ones. */
export const ProjectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Its chats, archived ones included. */
  chatCount: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const ProjectListSchema = z.object({
  /** By name. */
  projects: z.array(ProjectSchema),
  limit: z.number().int().positive(),
});
export type ProjectList = z.infer<typeof ProjectListSchema>;

export const ProjectCreateSchema = z.strictObject({ name: NAME });
export type ProjectCreate = z.infer<typeof ProjectCreateSchema>;

export const ProjectPatchSchema = z.strictObject({ name: NAME });
export type ProjectPatch = z.infer<typeof ProjectPatchSchema>;
