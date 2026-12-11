import type { ErrorCode } from '@nexus/shared';

const PROVIDER_NAMES: Readonly<Record<string, string>> = { groq: 'Groq' };

/**
 * A model's short name for the trust strip: `groq:openai/gpt-oss-120b` reads
 * "gpt-oss-120b · Groq". The offline test model says what it is.
 */
export function modelLabel(model: string | null, provider: string | null): string | null {
  if (provider === 'scripted') return 'Offline test model';
  if (model === null) return null;
  const name = model.slice(model.lastIndexOf(':') + 1);
  const short = name.slice(name.lastIndexOf('/') + 1);
  if (provider === null) return short;
  return `${short} · ${PROVIDER_NAMES[provider] ?? provider}`;
}

/** "850 ms", "2.4 s", "14 s". Rounding never shows "1000 ms" or "10.0 s". */
export function formatDuration(ms: number): string {
  if (Math.round(ms) < 1_000) return `${String(Math.round(ms))} ms`;
  const tenths = Math.round(ms / 100) / 10;
  if (tenths < 10) return `${tenths.toFixed(1)} s`;
  return `${String(Math.round(ms / 1_000))} s`;
}

/**
 * What a failed answer says after a reload, when only its error code was saved. The stream
 * itself carries the server's own, more precise wording.
 */
export function savedErrorText(code: string | null): string {
  switch (code as ErrorCode | null) {
    case 'provider_unavailable':
      return 'The AI model was unavailable, so this answer failed.';
    case 'payload_too_large':
      return 'The conversation was too long for the model.';
    case 'rate_limited':
    case 'quota_exhausted':
      return 'A usage limit was reached, so this answer failed.';
    default:
      return 'This answer failed.';
  }
}
