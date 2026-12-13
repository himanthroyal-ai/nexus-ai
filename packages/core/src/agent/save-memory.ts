import { z } from 'zod';
import {
  MEMORY_KINDS,
  MEMORY_POLICY,
  MEMORY_REFUSED,
  screenMemory,
  type MemoryCandidate,
  type MemoryKind,
} from '../memory/policy';
import { defineTool, ToolError, type Tool } from './tools';

/** What saving a memory did: added it, found it there already, or found the memory full. */
export type MemorySaved = 'added' | 'reinforced' | 'full';

/** The user's long-term memory, for the tool that saves to it once they approve. */
export interface MemoryStore {
  /** Saves a memory that passed the policy, as the user approved it. */
  save(
    memory: { readonly kind: MemoryKind; readonly content: string },
    signal: AbortSignal,
  ): Promise<MemorySaved>;
}

const SaveMemoryArguments = z.strictObject({
  content: z
    .string()
    .trim()
    .min(1)
    .max(MEMORY_POLICY.maxChars)
    .describe(
      'The memory: one short sentence about the user, in the third person, such as ' +
        '"Prefers metric units" or "Has a dog named Bruno".',
    ),
  kind: z
    .enum(MEMORY_KINDS)
    .default('fact')
    .describe(
      'preference (how they like things), fact (about them), instruction (a standing ' +
        'instruction for you) or episodic (an event or plan, kept for a few months).',
    ),
});
type SaveMemoryArgs = z.infer<typeof SaveMemoryArguments>;

/** A memory the user asked for is meant: only the policy's other rules apply. */
const ASKED_FOR = { importance: 0.8, confidence: 1 } as const;

/** The memory as the policy keeps it, or a ToolError saying why it can't be kept. */
function screened(args: SaveMemoryArgs): MemoryCandidate {
  const result = screenMemory({ kind: args.kind, content: args.content, ...ASKED_FOR });
  if (!result.ok) {
    throw new ToolError(
      `That can't be saved: ${MEMORY_REFUSED[result.reason]} Tell the user why, without ` +
        'repeating what they asked to save.',
    );
  }
  return result.memory;
}

const SAVED: Readonly<Record<MemorySaved, string>> = {
  added:
    "Saved to the user's long-term memory. They can see, change or forget it on the Memory " +
    'page.',
  reinforced:
    "The user's memory already holds this, so it was kept, and counts as more useful now.",
  full:
    "Not saved: the user's memory is full. They can forget memories they no longer need on " +
    'the Memory page, then ask again.',
};

/** The tool that saves a memory the user asked for, once they approve its exact words. */
export function saveMemoryTool(store: MemoryStore): Tool {
  return defineTool({
    name: 'save_memory',
    version: 1,
    description:
      "Saves a note to the user's long-term memory, for future conversations. Use it only " +
      'when the user asks you to remember something. They see the exact note and approve it ' +
      'before it is saved. Never save passwords, keys, payment or contact details, or ID ' +
      'numbers.',
    permission: 'consequential',
    arguments: SaveMemoryArguments,
    timeoutMs: 10_000,
    maxResultChars: 1_000,
    maxRequests: 2,
    // From a promise, so a memory the policy refuses fails it rather than throwing at once.
    describe: (args) =>
      Promise.resolve().then(() => `Save to your memory: “${screened(args).content}”`),
    run: async (args, { signal }) => {
      const memory = screened(args);
      const saved = await store.save({ kind: memory.kind, content: memory.content }, signal);
      return {
        text: SAVED[saved],
        summary:
          saved === 'full'
            ? 'Memory full: not saved'
            : saved === 'added'
              ? 'Saved to memory'
              : 'Already in memory',
        output: { kind: memory.kind, content: memory.content, saved },
      };
    },
  });
}
