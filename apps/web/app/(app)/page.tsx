import {
  BotIcon,
  BrainIcon,
  FileTextIcon,
  GlobeIcon,
  KeyRoundIcon,
  MessagesSquareIcon,
  RouteIcon,
  SquarePenIcon,
  type LucideIcon,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { StatusPanel } from '@/components/status/status-panel';
import { Button } from '@/components/ui/button';

export const metadata: Metadata = { title: 'Overview' };

interface Capability {
  icon: LucideIcon;
  title: string;
  description: string;
  phase: number;
  /** Shipped and usable now. */
  ready?: boolean;
}

const CAPABILITIES: readonly Capability[] = [
  {
    icon: KeyRoundIcon,
    title: 'Sign in with GitHub or Google',
    description: 'Private accounts with your data isolated by row-level security.',
    phase: 2,
    ready: true,
  },
  {
    icon: MessagesSquareIcon,
    title: 'Streaming chat',
    description: 'Fast answers you can stop, edit, regenerate and branch.',
    phase: 3,
    ready: true,
  },
  {
    icon: RouteIcon,
    title: 'Smart model routing',
    description: 'Picks a capable free model per task and falls back when one is busy.',
    phase: 4,
    ready: true,
  },
  {
    icon: BrainIcon,
    title: 'Memory you control',
    description: 'Remembers useful facts about you; view, edit or forget any of them.',
    phase: 5,
    ready: true,
  },
  {
    icon: FileTextIcon,
    title: 'Chat with your documents',
    description: 'PDF, Word, Markdown and CSV, answered with page-level citations.',
    phase: 6,
  },
  {
    icon: BotIcon,
    title: 'Agents and tools',
    description: 'Plans multi-step tasks, uses tools and asks before acting.',
    phase: 7,
  },
  {
    icon: GlobeIcon,
    title: 'Web research',
    description: 'Searches and reads the web, then answers with sources you can check.',
    phase: 8,
  },
];

export default function OverviewPage() {
  return (
    <div className="relative">
      {/* Soft accent glow behind the header; decorative only. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-[radial-gradient(60%_100%_at_50%_0%,color-mix(in_srgb,var(--primary)_10%,transparent),transparent)]"
      />

      <div className="relative mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 sm:py-14">
        <header className="max-w-2xl space-y-4">
          <p className="inline-flex items-center gap-2 rounded-full border border-border bg-surface-1 px-3 py-1 text-xs text-muted-foreground">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
            Development preview
          </p>
          <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
            Welcome to NEXUS AI
          </h1>
          <p className="text-[15px] leading-relaxed text-muted-foreground">
            A multi-model assistant that remembers context, reads your documents and researches the
            web with sources you can check — running entirely on free tiers. Chat is live; the other
            features below arrive phase by phase.
          </p>
          <Button asChild size="lg" className="px-3.5">
            <Link href="/chat">
              <SquarePenIcon aria-hidden="true" />
              Start a chat
            </Link>
          </Button>
        </header>

        <div className="mt-10 grid items-start gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <StatusPanel />

          <section aria-labelledby="roadmap-heading">
            <h2 id="roadmap-heading" className="text-base font-semibold">
              Roadmap
            </h2>
            <ul className="mt-3 grid gap-2">
              {CAPABILITIES.map(({ icon: Icon, title, description, phase, ready }) => (
                <li
                  key={title}
                  className="flex items-start gap-3 rounded-xl border border-border bg-surface-1 p-3.5"
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2">
                    <Icon className="size-4 text-accent-text" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{title}</p>
                    <p className="text-[13px] text-muted-foreground">{description}</p>
                  </div>
                  {ready ? (
                    <span className="shrink-0 rounded-full border border-success/30 bg-success/5 px-2 py-0.5 text-[11px] font-medium text-success">
                      Ready
                    </span>
                  ) : (
                    <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-subtle-foreground">
                      Phase {phase}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
