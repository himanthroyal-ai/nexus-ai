export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * Structured log line. Workers Logs indexes the fields of logged objects.
 *
 * Callers pass explicit, safe fields only. Never log request or response bodies, prompts,
 * document text, tokens, API keys, cookies, IP addresses or user agents (SECURITY.md).
 */
export function log(level: LogLevel, message: string, fields: Record<string, unknown> = {}): void {
  const entry = { level, message, ...fields };
  if (level === 'error') console.error(entry);
  else if (level === 'warn') console.warn(entry);
  else console.log(entry);
}

const MAX_MESSAGE_LENGTH = 500;

/** Error details for logs (never for responses). */
export function serializeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message.slice(0, MAX_MESSAGE_LENGTH),
      stack: error.stack,
    };
  }
  return { name: 'NonError', message: String(error).slice(0, MAX_MESSAGE_LENGTH) };
}
