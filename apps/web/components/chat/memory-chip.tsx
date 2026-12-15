'use client';

import type { UsedMemory } from '@nexus/shared';
import { BrainIcon } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { MEMORY_KIND_LABEL } from '@/lib/memories';

interface MemoryChipProps {
  /** The memories the answer used that are still saved, in the order it ranked them. */
  readonly memories: readonly UsedMemory[];
  /** How many it used that have since been forgotten. */
  readonly forgotten: number;
}

/**
 * "Memory used" (UI_DESIGN §5): which of the user's memories shaped an answer, and the way to
 * the memory manager to edit or forget them. Nothing shows for an answer that used none.
 */
export function MemoryChip({ memories, forgotten }: MemoryChipProps) {
  const count = memories.length + forgotten;
  if (count === 0) return null;
  const label = count === 1 ? '1 memory' : `${String(count)} memories`;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          aria-label={`Used ${label}`}
          className="rounded-full font-normal text-subtle-foreground"
        >
          <BrainIcon aria-hidden="true" />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 bg-surface-2/72 inset-shadow-[0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-lg">
        <h3 className="text-xs font-medium text-muted-foreground">Memories this answer used</h3>
        {memories.length > 0 ? (
          <ul className="mt-2 space-y-2">
            {memories.map((memory) => (
              <li key={memory.id} className="text-sm leading-snug">
                <span className="mr-1.5 text-xs text-muted-foreground">
                  {MEMORY_KIND_LABEL[memory.kind]}:
                </span>
                {memory.content}
              </li>
            ))}
          </ul>
        ) : null}
        {forgotten > 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {forgotten === 1
              ? memories.length > 0
                ? 'And 1 you have since forgotten.'
                : 'You have since forgotten it.'
              : memories.length > 0
                ? `And ${String(forgotten)} you have since forgotten.`
                : 'You have since forgotten them.'}
          </p>
        ) : null}
        <Link
          href="/memory"
          className="mt-3 inline-block rounded text-xs font-medium text-accent-text underline-offset-2 hover:underline focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none dark:focus-visible:ring-ring/50"
        >
          Manage memories
        </Link>
      </PopoverContent>
    </Popover>
  );
}
