/**
 * The name a new chat greets you by: the first word of your display name. A name that came in
 * capitals from the sign-in provider is written the usual way, so the greeting doesn't shout
 * ("How can I help, BONDALAKUNTA?" in the review of 25 Dec 2026). You can change the name itself
 * in Settings → Profile.
 */
export function greetingName(displayName: string | null | undefined): string | null {
  const first = displayName?.trim().split(/\s+/u)[0];
  if (first === undefined || first === '') return null;
  const letters = first.replace(/[^\p{L}]/gu, '');
  const shouting =
    letters.length > 1 && letters === letters.toUpperCase() && letters !== letters.toLowerCase();
  if (!shouting) return first;
  const lower = first.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}
