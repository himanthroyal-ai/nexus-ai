import { z } from 'zod';
import { counted } from './documents';
import { defineTool } from './tools';

/**
 * The plan (ARCHITECTURE §5.3, Plan): for a task with several steps, the model's first call
 * lists the steps in order. It is the model's own call, so a plan costs no extra request, and a
 * simple question skips it. The run keeps it, the timeline shows it, and it is not a tool call:
 * it runs nothing and counts against no ceiling but the steps the model takes.
 */
export const PLAN_TOOL = 'plan';

/** The steps a plan holds, at most. */
export const MAX_PLAN_STEPS = 8;

const PlanArguments = z
  .object({
    steps: z
      .array(z.string().trim().min(1).max(200))
      .min(2)
      .max(MAX_PLAN_STEPS)
      .describe('The steps in order, each a short sentence: what to find or work out, and how.'),
  })
  .strict();

const PLAN_NOTED = 'Plan noted. Carry it out now, starting with the first step.';

export const planTool = defineTool({
  name: PLAN_TOOL,
  version: 1,
  description:
    'Before a task that needs three or more tool calls, call this first, once, with your plan. ' +
    'Then carry it out, changing course if a result calls for it. Skip it for anything simpler.',
  permission: 'read_only',
  arguments: PlanArguments,
  timeoutMs: 1_000,
  maxResultChars: 200,
  maxRequests: 0,
  run: (args) =>
    Promise.resolve({
      text: PLAN_NOTED,
      summary: `Planned ${counted(args.steps.length, 'step')}`,
      output: { steps: args.steps },
    }),
});
