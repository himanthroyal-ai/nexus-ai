'use client';

import { BrandMark } from '@/components/shell/brand';

/** Starting points that work today; each fills the composer, and nothing is sent until you do. */
const SUGGESTIONS: readonly { title: string; hint: string; prompt: string }[] = [
  {
    title: 'Explain some code',
    hint: 'Paste it in and get a walkthrough',
    prompt: 'Explain what this code does, step by step:\n\n',
  },
  {
    title: 'Draft a message',
    hint: 'An email, a note, a reply',
    prompt: 'Help me write a short, friendly email that ',
  },
  {
    title: 'Make a plan',
    hint: 'Steps, a schedule, a checklist',
    prompt: 'Make me a simple step-by-step plan to ',
  },
  {
    title: 'Brainstorm ideas',
    hint: 'Names, topics, gifts, projects',
    prompt: 'Give me 10 ideas for ',
  },
];

export function Welcome({
  name,
  onPick,
}: {
  readonly name: string | null;
  readonly onPick: (prompt: string) => void;
}) {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col items-center px-4 pt-[10vh] pb-8 text-center">
      <BrandMark className="size-10" />
      <h1 className="mt-5 text-2xl font-semibold tracking-tight text-balance">
        {name ? `How can I help, ${name}?` : 'How can I help?'}
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Answers come from a free AI model. It can make mistakes, so check what matters.
      </p>
      <ul className="mt-8 grid w-full gap-2 sm:grid-cols-2">
        {SUGGESTIONS.map(({ title, hint, prompt }) => (
          <li key={title}>
            <button
              type="button"
              className="w-full rounded-xl border border-border bg-surface-1 px-4 py-3 text-left transition-colors hover:bg-surface-2 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none dark:focus-visible:ring-ring/50"
              onClick={() => {
                onPick(prompt);
              }}
            >
              <span className="block text-sm font-medium">{title}</span>
              <span className="block text-xs text-muted-foreground">{hint}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
