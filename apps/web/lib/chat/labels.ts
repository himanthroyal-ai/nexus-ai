import { findModel, findProvider } from '@nexus/core';
import type { ErrorCode, FallbackNotice, FallbackReason } from '@nexus/shared';

/**
 * A model's short name for the trust strip, from the model registry:
 * `groq:openai/gpt-oss-120b` reads "gpt-oss-120b · Groq". A model that has left the registry,
 * on an older answer, is named from its id. The offline test model says what it is.
 */
export function modelLabel(model: string | null, provider: string | null): string | null {
  if (provider === 'scripted') return 'Offline test model';
  if (model === null) return null;
  const known = findModel(model);
  if (known) return `${known.name} · ${providerName(known.provider)}`;
  const short = shortName(model);
  if (provider === null) return short;
  return `${short} · ${providerName(provider)}`;
}

/**
 * A model as a sentence names it: `groq:openai/gpt-oss-120b` is "gpt-oss-120b on Groq". The
 * offline test models, and models that have left the registry, are named from their id.
 */
export function modelInSentence(id: string): string {
  const known = findModel(id);
  if (known) return `${known.name} on ${providerName(known.provider)}`;
  const colon = id.indexOf(':');
  const provider = colon === -1 ? null : id.slice(0, colon);
  if (provider === 'scripted') return `the offline model ${shortName(id)}`;
  return provider === null ? id : `${shortName(id)} on ${providerName(provider)}`;
}

/** What the model that was passed over did, or why it couldn't answer. */
const PASSED_OVER: Record<FallbackReason, string> = {
  rate_limited: 'was busy',
  timeout: 'took too long',
  unavailable: 'was unavailable',
  too_long: 'couldn’t take a conversation this long',
  unsupported: 'can’t do what this message needs',
  no_consent: 'may train on chats, and you haven’t opted in',
  region: 'isn’t offered in your region',
  private_context: 'isn’t used with your memories or files',
};

/**
 * Why another model wrote an answer: "gpt-oss-120b on Groq was busy, so the same model on
 * Cloudflare answered." `to` is the model that wrote it (the answer's own), if known.
 */
export function fallbackText(notice: FallbackNotice, to: string | null, writing = false): string {
  const replaced = findModel(notice.from);
  const replacement = to === null ? undefined : findModel(to);
  let next = 'another model';
  if (replacement && replaced?.family === replacement.family) {
    next = `the same model on ${providerName(replacement.provider)}`;
  } else if (to !== null) {
    next = modelInSentence(to);
  }
  const text = `${modelInSentence(notice.from)} ${PASSED_OVER[notice.reason]}, so ${next} ${
    writing ? 'is answering' : 'answered'
  }.`;
  // Model names keep their own case ("gpt-oss-120b"); only "the …" starts with a capital.
  return text.startsWith('the ') ? `T${text.slice(1)}` : text;
}

function providerName(id: string): string {
  return findProvider(id)?.name ?? id;
}

/** A model's name from its id: `groq:openai/gpt-oss-120b` is `gpt-oss-120b`. */
function shortName(id: string): string {
  // Provider ids have no colon, but model names may (`ollama:qwen3.5:4b`).
  const name = id.slice(id.indexOf(':') + 1);
  return name.slice(name.lastIndexOf('/') + 1);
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
