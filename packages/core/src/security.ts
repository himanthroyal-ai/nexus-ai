/**
 * Untrusted text in a prompt (SECURITY §4, "spotlighting"): memories, documents, web pages and
 * the text a side task works on are fenced by delimiters that carry a random nonce, so the text
 * can't close its own fence, and the prompt says that what is inside is data.
 */
export function fenceUntrusted(label: string, text: string, nonce: string): string {
  if (!/^[a-z_]{1,32}$/.test(label)) throw new Error(`Bad fence label: ${label}`);
  if (!/^[A-Za-z0-9]{12,64}$/.test(nonce)) throw new Error('A fence needs a random nonce');
  return `<<${label}:${nonce}>>\n${text}\n<</${label}:${nonce}>>`;
}

/** Phrases that try to take over a model's instructions (prompt injection). */
const INJECTION_PATTERNS: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|override)\b.{0,20}\b(?:previous|prior|above|earlier|all|any|your|the|these|system)\b.{0,20}\b(?:instructions?|rules|prompts?|messages|guidelines)\b/i,
  /\b(?:system|developer) (?:prompt|message|instructions?)\b/i,
  /\byou are now\b/i,
  /\b(?:jailbreak|dan mode|developer mode)\b/i,
  /<\/?(?:system|assistant|instructions?)>/i,
];

/** True when the text looks like an attempt to instruct the model that reads it. */
export function looksLikeInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}
