import { z } from 'zod';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const SiteverifySchema = z.object({
  success: z.boolean(),
  hostname: z.string().optional(),
  action: z.string().optional(),
  'error-codes': z.array(z.string()).optional(),
  metadata: z.object({ result_with_testing_key: z.boolean().optional() }).optional(),
});

export interface TurnstileCheck {
  /** The token the widget produced in the browser (single use, valid 5 minutes). */
  token: string;
  /** The widget's action name. Checked for real keys. */
  action: string;
  /** The hostname of the page that showed the widget. Checked for real keys. */
  hostname: string;
  /** The visitor's IP (CF-Connecting-IP), which helps Cloudflare's validation. Not logged. */
  remoteIp?: string | undefined;
  /**
   * Cloudflare's published test keys pass every token. Local and CI runs use them; production
   * refuses their results, so a misconfigured deployment fails closed.
   */
  allowTestKeys: boolean;
}

export type TurnstileResult = { ok: true } | { ok: false; reason: string };

/**
 * Validates a Turnstile token with Cloudflare's siteverify API. Returns why a token was
 * refused; throws only when siteverify itself cannot be reached or answers unexpectedly.
 */
export async function verifyTurnstile(
  secret: string,
  check: TurnstileCheck,
): Promise<TurnstileResult> {
  const body = new FormData();
  body.set('secret', secret);
  body.set('response', check.token);
  if (check.remoteIp) body.set('remoteip', check.remoteIp);

  const response = await fetch(SITEVERIFY_URL, {
    method: 'POST',
    body,
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Turnstile siteverify answered ${String(response.status)}`);
  const result = SiteverifySchema.parse(await response.json());

  if (!result.success) {
    const codes = result['error-codes'] ?? [];
    return { ok: false, reason: codes.length > 0 ? codes.join(',') : 'not_successful' };
  }
  if (result.metadata?.result_with_testing_key === true) {
    return check.allowTestKeys ? { ok: true } : { ok: false, reason: 'test_key_refused' };
  }
  if (result.action !== check.action) return { ok: false, reason: 'action_mismatch' };
  if (result.hostname !== check.hostname) return { ok: false, reason: 'hostname_mismatch' };
  return { ok: true };
}
