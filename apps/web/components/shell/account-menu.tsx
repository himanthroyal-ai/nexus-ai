'use client';

import { LogOutIcon, SettingsIcon, UserRoundIcon } from 'lucide-react';
import Link from 'next/link';
import { useAuth } from '@/components/auth/auth-provider';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export function AccountMenu() {
  const { state, signOut } = useAuth();
  if (state.status !== 'signed_in' || !state.me) return null;

  const { profile } = state.me;
  const email = state.user.email;
  const name = profile.displayName ?? email ?? 'Your account';

  return (
    // Not modal: a modal menu hides the page from screen readers while its links can still
    // take the focus (axe: aria-hidden-focus). Esc and a click outside still close it.
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        {/* The button shows a picture, never text, so its name stays exactly what users see
            and say (WCAG 2.5.3). */}
        <Button variant="ghost" size="icon" className="rounded-full" aria-label="Account">
          <Avatar className="size-7">
            {profile.avatarUrl ? (
              // The picture comes from the sign-in provider; don't tell it which page asked.
              <AvatarImage src={profile.avatarUrl} alt="" referrerPolicy="no-referrer" />
            ) : null}
            <AvatarFallback>
              <UserRoundIcon className="size-4 text-muted-foreground" aria-hidden="true" />
            </AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="space-y-0.5">
          <span className="block truncate font-medium">{name}</span>
          {email && email !== name ? (
            <span className="block truncate text-xs font-normal text-muted-foreground">
              {email}
            </span>
          ) : null}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/settings">
            <SettingsIcon aria-hidden="true" />
            Settings
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            void signOut();
          }}
        >
          <LogOutIcon aria-hidden="true" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
