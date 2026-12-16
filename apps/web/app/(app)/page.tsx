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
}

const CAPABILITIES: readonly Capability[] = [
  {
    icon: KeyRoundIcon,
    title: 'Sign in with GitHub or Google',
    description: 'Private accounts with your data isolated by row-level security.',
  },
  {
    icon: MessagesSquareIcon,
    title: 'Streaming chat',
    description: 'Fast answers you can stop, edit, regenerate and branch.',
  },
  {
    icon: RouteIcon,
    title: 'Smart model routing',
    description: 'Picks a capable free model per task and falls back when one is busy.',
  },
  {
    icon: BrainIcon,
    title: 'Memory you control',
    description: 'Remembers useful facts about you; view, edit or forget any of them.',
  },
  {
    icon: FileTextIcon,
    title: 'Chat with your documents',
    description: 'PDF, Word, Markdown and CSV, answered with page-level citations.',
  },
  {
    icon: BotIcon,
    title: 'Agents and tools',
    description: 'Plans multi-step tasks, uses tools and asks before acting.',
  },
  {
    icon: GlobeIcon,
    title: 'Web research',
    description: 'Searches and reads the web, then answers with sources you can check.',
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
            Preview · invite-only
          </p>
          <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
            Welcome to NEXUS AI
          </h1>
          <p className="text-[15px] leading-relaxed text-muted-foreground">
            A multi-model assistant that remembers context, reads your documents and researches the
            web with sources you can check — running entirely on free tiers.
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

          <section aria-labelledby="capabilities-heading">
            <h2 id="capabilities-heading" className="text-base font-semibold">
              What NEXUS can do
            </h2>
            <ul className="mt-3 grid gap-2">
              {CAPABILITIES.map(({ icon: Icon, title, description }) => (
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
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
