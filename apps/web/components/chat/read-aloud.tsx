'use client';

import { SquareIcon, Volume2Icon } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { speakableText, speechChunks } from '@/lib/voice/text';

/**
 * Reading answers aloud with the browser's own voices (speechSynthesis): the text stays on the
 * device, and costs nothing. One answer is read at a time.
 */

const reading: { id: string | null; run: number } = { id: null, run: 0 };
const listeners = new Set<() => void>();

function setReading(id: string | null) {
  reading.id = id;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const canSpeak = () =>
  typeof window !== 'undefined' &&
  'speechSynthesis' in window &&
  typeof SpeechSynthesisUtterance !== 'undefined';

const noSubscription = () => () => undefined;

/** Stops whatever is being read. */
export function stopReading() {
  reading.run += 1;
  setReading(null);
  if (canSpeak()) window.speechSynthesis.cancel();
}

/** Reads one answer aloud, stopping any other. */
export function readAloud(id: string, markdown: string) {
  stopReading();
  const pieces = speechChunks(speakableText(markdown));
  if (pieces.length === 0) return;
  const run = reading.run;
  const finished = () => {
    // A later answer, or Stop, has taken over: its own handlers say when it ends.
    if (reading.run === run) setReading(null);
  };
  setReading(id);
  pieces.forEach((piece, index) => {
    const utterance = new SpeechSynthesisUtterance(piece);
    if (index === pieces.length - 1) utterance.addEventListener('end', finished);
    utterance.addEventListener('error', finished);
    window.speechSynthesis.speak(utterance);
  });
}

/** "Read aloud" for one answer; while it is read, "Stop reading". */
export function ReadAloudButton({ id, text }: { readonly id: string; readonly text: string }) {
  const supported = useSyncExternalStore(noSubscription, canSpeak, () => false);
  const active = useSyncExternalStore(
    subscribe,
    () => reading.id === id,
    () => false,
  );
  // An answer that goes away (another conversation, a new version) stops being read.
  useEffect(
    () => () => {
      if (reading.id === id) stopReading();
    },
    [id],
  );

  if (!supported) return null;
  const label = active ? 'Stop reading' : 'Read aloud';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          onClick={() => {
            if (active) stopReading();
            else readAloud(id, text);
          }}
        >
          {active ? (
            <SquareIcon aria-hidden="true" className="fill-current" />
          ) : (
            <Volume2Icon aria-hidden="true" />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
