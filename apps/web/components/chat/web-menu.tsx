'use client';

import { ChevronDownIcon, GlobeIcon, TelescopeIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

/** How the next answer uses the web: not at all, searched as it needs, or researched. */
export type WebChoice = 'off' | 'search' | 'research';

const CHOICES: readonly { value: WebChoice; name: string; detail: string }[] = [
  { value: 'off', name: 'Off', detail: 'Answer without the web' },
  { value: 'search', name: 'Search', detail: 'The answer may search the web and read pages' },
  {
    value: 'research',
    name: 'Research',
    detail: 'Plans a few searches, reads the best pages, and brings them together',
  },
];

const LABELS: Readonly<Record<WebChoice, string>> = {
  off: 'Web: off',
  search: 'Web: search',
  research: 'Web: research',
};

function isWebChoice(value: string): value is WebChoice {
  return value === 'off' || value === 'search' || value === 'research';
}

/** What a message, or a new answer, asks of the web: nothing when Web is off. */
export function webRequest(choice: WebChoice): { web?: true; research?: true } {
  if (choice === 'search') return { web: true };
  if (choice === 'research') return { research: true };
  return {};
}

/**
 * Web in the message box (UI_DESIGN §3): off; Search, where the answer may search the web and
 * read pages, citing them; or Research, where the app plans a few searches, reads the best
 * pages they find, and the answer brings them together. Each search counts against the user's
 * daily share.
 */
export function WebMenu({
  choice,
  onChange,
  disabled = false,
}: {
  readonly choice: WebChoice;
  readonly onChange: (choice: WebChoice) => void;
  readonly disabled?: boolean;
}) {
  const Icon = choice === 'research' ? TelescopeIcon : GlobeIcon;
  return (
    // Not modal, like the model picker: a modal menu hides the page from screen readers.
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          aria-label={LABELS[choice]}
          className={cn(
            'h-8 shrink-0 gap-1.5 rounded-full px-2.5 text-[13px] font-normal text-muted-foreground',
            choice !== 'off' && 'bg-primary/10 text-accent-text hover:bg-primary/15',
          )}
        >
          <Icon aria-hidden="true" />
          {/* A phone's narrow row shows the icon; the button's label still says it. */}
          <span className="max-sm:hidden">{choice === 'research' ? 'Research' : 'Web'}</span>
          <ChevronDownIcon aria-hidden="true" className="size-3.5 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        className="w-72 max-w-[calc(100vw-2rem)] bg-surface-2/72 p-1.5 inset-shadow-[0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-lg"
      >
        <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
          Answer from the web
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={choice}
          onValueChange={(next) => {
            if (isWebChoice(next)) onChange(next);
          }}
        >
          {CHOICES.map((item) => (
            <DropdownMenuRadioItem key={item.value} value={item.value} className="items-start">
              <span className="flex flex-col gap-0.5">
                <span>{item.name}</span>
                <span className="text-xs text-muted-foreground">{item.detail}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <p className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
          Each search counts against your daily share of web searches. Research makes up to four.
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
