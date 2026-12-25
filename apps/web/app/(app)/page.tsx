import {
  BotIcon,
  BrainIcon,
  FileTextIcon,
  GlobeIcon,
  RouteIcon,
  ShieldCheckIcon,
  SquarePenIcon,
  type LucideIcon,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Button } from '@/components/ui/button';

export const metadata: Metadata = { title: 'Overview' };

interface Capability {
  icon: LucideIcon;
  title: string;
  description: string;
}

/**
 * What NEXUS does for you, in your words rather than the stack's (review of 25 Dec 2026): the
 * system status card moved to the Admin page, and "row-level security" became "private".
 */
const CAPABILITIES: readonly Capability[] = [
  {
    icon: RouteIcon,
    title: 'Fast answers from the right model',
    description: 'Picks a quick, free AI model for each question, and another if one is busy.',
  },
  {
    icon: BrainIcon,
    title: 'Remembers what matters',
    description: 'Keeps useful things you tell it. See, edit or forget any of them.',
  },
  {
    icon: FileTextIcon,
    title: 'Answers from your documents',
    description: 'Add PDF, Word, Markdown or CSV files and get answers that cite the page.',
  },
  {
    icon: GlobeIcon,
    title: 'Researches the web',
    description: 'Searches and reads pages, then answers with sources you can check.',
  },
  {
    icon: BotIcon,
    title: 'Handles multi-step tasks',
    description: 'Plans the steps, uses tools, and asks before doing anything that matters.',
  },
  {
    icon: ShieldCheckIcon,
    title: 'Your chats stay private',
    description: 'Only you see your chats, memories and files. Export or delete them any time.',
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
            Free · invite-only preview
          </p>
          <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
            Welcome to NEXUS AI
          </h1>
          <p className="text-[15px] leading-relaxed text-muted-foreground">
            Your free AI assistant. Ask anything, get help with code and writing, chat with your own
            documents, and get answers from the web with sources you can check.
          </p>
          <Button asChild size="lg" className="px-3.5">
            <Link href="/chat">
              <SquarePenIcon aria-hidden="true" />
              Start a chat
            </Link>
          </Button>
        </header>

        <section aria-labelledby="capabilities-heading" className="mt-10">
          <h2 id="capabilities-heading" className="text-base font-semibold">
            What NEXUS can do
          </h2>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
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
  );
}
