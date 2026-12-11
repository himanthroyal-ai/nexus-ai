'use client';

import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { readTheme } from '@/lib/theme';

/** Loaded from Cloudflare as their docs require (never proxied or bundled); allowed by the CSP. */
const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
/** The 'flexible' widget is at least 300 px wide; narrower spaces get the compact one. */
const FLEXIBLE_MIN_WIDTH = 300;

interface RenderOptions {
  sitekey: string;
  action: string;
  theme: 'light' | 'dark';
  size: 'flexible' | 'compact';
  'response-field': boolean;
  'refresh-expired': 'auto';
  callback: (token: string) => void;
  'expired-callback': () => void;
  'timeout-callback': () => void;
  /** Returning true tells Turnstile the error is handled, so it logs nothing. */
  'error-callback': (code: string) => boolean;
  'unsupported-callback': () => void;
}

interface TurnstileApi {
  render: (container: HTMLElement, options: RenderOptions) => string | null | undefined;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | undefined;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.addEventListener('load', () => {
      if (window.turnstile) resolve(window.turnstile);
      else reject(new Error('Turnstile loaded without its API'));
    });
    script.addEventListener('error', () => {
      // Let a later attempt try again.
      loading = undefined;
      script.remove();
      reject(new Error('Turnstile could not be loaded'));
    });
    document.head.append(script);
  });
  return loading;
}

export interface TurnstileHandle {
  /** Asks for a new token, e.g. after the server refused one. Tokens are single-use. */
  reset: () => void;
}

export type TurnstileProblem = 'load' | 'challenge' | 'unsupported';

interface TurnstileProps {
  siteKey: string;
  /** Checked by the server, which accepts the token only for this action. */
  action: string;
  /** A new token, or null when the last one expired or the check failed. */
  onToken: (token: string | null) => void;
  onProblem: (problem: TurnstileProblem) => void;
  ref?: Ref<TurnstileHandle>;
}

/** Cloudflare's bot check. It usually passes without the visitor doing anything. */
export function Turnstile({ siteKey, action, onToken, onProblem, ref }: TurnstileProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetRef = useRef<string | null>(null);
  // The widget is created once; its callbacks always reach the latest handlers.
  const handlers = useRef({ onToken, onProblem });
  useEffect(() => {
    handlers.current = { onToken, onProblem };
  });

  useImperativeHandle(
    ref,
    () => ({
      reset() {
        const id = widgetRef.current;
        if (id !== null) window.turnstile?.reset(id);
      },
    }),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    loadTurnstile().then(
      (api) => {
        const container = containerRef.current;
        if (cancelled || !container) return;
        widgetRef.current =
          api.render(container, {
            sitekey: siteKey,
            action,
            theme: readTheme(),
            size: container.clientWidth < FLEXIBLE_MIN_WIDTH ? 'compact' : 'flexible',
            'response-field': false,
            'refresh-expired': 'auto',
            callback: (token) => {
              handlers.current.onToken(token);
            },
            'expired-callback': () => {
              handlers.current.onToken(null);
            },
            'timeout-callback': () => {
              handlers.current.onToken(null);
            },
            'error-callback': () => {
              handlers.current.onToken(null);
              handlers.current.onProblem('challenge');
              return true;
            },
            'unsupported-callback': () => {
              handlers.current.onProblem('unsupported');
            },
          }) ?? null;
      },
      () => {
        if (!cancelled) handlers.current.onProblem('load');
      },
    );
    return () => {
      cancelled = true;
      const id = widgetRef.current;
      widgetRef.current = null;
      if (id !== null) window.turnstile?.remove(id);
    };
  }, [siteKey, action]);

  return <div ref={containerRef} className="flex min-h-[65px] w-full justify-center" />;
}
