/**
 * Origin of the API. Empty in production: the UI and API are served by the same Worker.
 * `next dev` sets it via `.env.development` because the dev servers run on different ports.
 */
export const API_ORIGIN: string = process.env.NEXT_PUBLIC_API_ORIGIN ?? '';

// Public settings, built into the bundle. Locally `pnpm dev:env` writes them to .env.local.
/** Supabase project URL, e.g. https://<ref>.supabase.co. Used for sign-in only: data goes via the API. */
export const SUPABASE_URL: string = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(
  /\/+$/,
  '',
);
/** Publishable key (sb_publishable_…): safe in the browser, where row-level security guards every row. */
export const SUPABASE_PUBLISHABLE_KEY: string =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '';
/** Cloudflare Turnstile site key for the onboarding check. */
export const TURNSTILE_SITE_KEY: string = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '';

/** False in a build made without Supabase settings: sign-in is then unavailable. */
export const AUTH_CONFIGURED: boolean = SUPABASE_URL !== '' && SUPABASE_PUBLISHABLE_KEY !== '';
