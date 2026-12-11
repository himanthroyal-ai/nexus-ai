import { z } from 'zod';

export const ENVIRONMENTS = ['development', 'test', 'production'] as const;
export const EnvironmentSchema = z.enum(ENVIRONMENTS);
export type Environment = z.infer<typeof EnvironmentSchema>;

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('nexus-api'),
  version: z.string().min(1),
  environment: EnvironmentSchema,
  time: z.iso.datetime(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
