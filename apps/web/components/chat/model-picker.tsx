'use client';

import { AUTO_MODEL, type ModelOption, type ModelStatus } from '@nexus/shared';
import {
  ChevronDownIcon,
  LoaderCircleIcon,
  RotateCwIcon,
  SettingsIcon,
  SparklesIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { fetchModels } from '@/lib/chat/api';
import { availabilityText, choiceLabel, contextSize } from '@/lib/chat/models';
import { cn } from '@/lib/utils';

/** A list of models as loaded, and when: their health and quota were true then. */
interface LoadedModels {
  readonly models: readonly ModelOption[];
  readonly at: Date;
}

/** The last list loaded, shown at once the next time a menu opens, while it loads again. */
let lastLoaded: LoadedModels | null = null;

/** The models, loaded each time the menu opens: their health and quota change by the minute. */
function useModelList(open: boolean) {
  const [loaded, setLoaded] = useState<LoadedModels | null>(lastLoaded);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetchModels({ signal: controller.signal }).then(
      ({ models }) => {
        lastLoaded = { models, at: new Date() };
        setLoaded(lastLoaded);
        setFailed(false);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => {
      controller.abort();
    };
  }, [open, attempt]);

  const retry = () => {
    setFailed(false);
    setAttempt((current) => current + 1);
  };
  return { loaded, failed, retry };
}

const STATUS_DOT: Record<ModelStatus, string> = {
  ready: 'bg-success',
  limited: 'bg-warning',
  unavailable: 'bg-destructive',
};

interface ModelPickerProps {
  /** `auto`, or the chosen model's id. */
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly disabled?: boolean;
}

/**
 * Chooses the model that answers: Auto (the router picks for each message) or one model, with
 * each model's health and about how much of its free quota is left today (UI_DESIGN §5).
 */
export function ModelPicker({ value, onChange, disabled = false }: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const { loaded, failed, retry } = useModelList(open);
  const models = loaded?.models ?? null;
  const label = choiceLabel(value, models);
  const anyQuota = models?.some((model) => model.answersLeft !== null) ?? false;

  return (
    // Not modal: a modal menu hides the rest of the page from screen readers while its links
    // and buttons stay focusable (axe: aria-hidden-focus). Escape and a click outside close it.
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          aria-label={`Model: ${label}`}
          className="h-8 max-w-full min-w-0 shrink gap-1.5 rounded-full px-2.5 text-[13px] font-normal text-muted-foreground"
        >
          {value === AUTO_MODEL ? <SparklesIcon aria-hidden="true" /> : null}
          <span className="truncate">{label}</span>
          <ChevronDownIcon aria-hidden="true" className="size-3.5 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        className="w-80 max-w-[calc(100vw-2rem)] bg-surface-2/72 p-1.5 inset-shadow-[0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-lg"
      >
        <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
          Model
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          <DropdownMenuRadioItem value={AUTO_MODEL} className="items-start py-2">
            <SparklesIcon aria-hidden="true" className="mt-0.5 text-accent-text" />
            <span className="min-w-0">
              <span className="block font-medium">Auto</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Picks a free model for each message
              </span>
            </span>
          </DropdownMenuRadioItem>
          {loaded && loaded.models.length > 0 ? <DropdownMenuSeparator /> : null}
          {loaded?.models.map((option) => (
            <ModelItem key={option.id} option={option} now={loaded.at} />
          ))}
        </DropdownMenuRadioGroup>
        {loaded?.models.some((option) => option.blocked === 'no_consent') ? (
          <>
            <DropdownMenuSeparator />
            {/* A model you haven't opted in to can't be chosen here: Settings is where. */}
            <DropdownMenuItem asChild className="text-xs">
              <Link href="/settings#privacy">
                <SettingsIcon aria-hidden="true" />
                Opt in to models that may train, in Settings
              </Link>
            </DropdownMenuItem>
          </>
        ) : null}

        {loaded === null && !failed ? (
          <p
            role="status"
            className="flex items-center gap-2 px-2 py-2 text-xs text-muted-foreground"
          >
            <LoaderCircleIcon aria-hidden="true" className="size-3.5 animate-spin" />
            Loading models…
          </p>
        ) : null}
        {failed ? (
          <>
            <p className="px-2 pt-2 pb-1 text-xs text-muted-foreground">
              {loaded === null
                ? 'The models couldn’t be loaded.'
                : 'This list couldn’t be updated, so it may be out of date.'}
            </p>
            <DropdownMenuItem
              onSelect={(event) => {
                // Keep the menu open to show the list.
                event.preventDefault();
                retry();
              }}
            >
              <RotateCwIcon aria-hidden="true" />
              Try again
            </DropdownMenuItem>
          </>
        ) : null}
        {anyQuota ? (
          <p className="px-2 pt-2 pb-1 text-[11px] text-subtle-foreground">
            Free quotas are shared by everyone using NEXUS, so counts are approximate.
          </p>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ModelItem({ option, now }: { readonly option: ModelOption; readonly now: Date }) {
  const blocked = option.blocked !== null;
  const availability = availabilityText(option, now);
  return (
    <DropdownMenuRadioItem
      value={option.id}
      disabled={blocked}
      // A model that can't be chosen still says why, at full contrast.
      className="items-start py-2 data-disabled:opacity-100"
    >
      {/* As wide as Auto's icon, so every name starts at the same place. */}
      <span aria-hidden="true" className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
        <span
          className={cn(
            'size-2 rounded-full',
            blocked ? 'bg-subtle-foreground/50' : STATUS_DOT[option.status],
          )}
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className={cn('truncate font-medium', blocked && 'text-muted-foreground')}>
            {option.name}
          </span>
          {option.mayTrain ? (
            <span className="shrink-0 rounded-full border border-border px-1.5 text-[10px] leading-4 font-medium text-muted-foreground">
              Opt-in
            </span>
          ) : null}
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {option.providerName} · {contextSize(option.contextWindow)} context
          {option.vision ? ' · reads images' : ''}
        </span>
        {availability === null ? null : (
          <span className="mt-0.5 block text-xs text-muted-foreground">{availability}</span>
        )}
      </span>
    </DropdownMenuRadioItem>
  );
}
