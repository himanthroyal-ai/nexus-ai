/**
 * Stops a build whose output contains a secret. Next inlines every NEXT_PUBLIC_ variable into
 * the browser bundle, so one misnamed variable would publish a server key to every visitor.
 * Only names are ever reported, never values.
 */

/** Markers of credentials that must never reach a browser. */
const SECRET_MARKERS: { label: string; pattern: RegExp }[] = [
  { label: 'a Supabase secret key (sb_secret_…)', pattern: /sb_secret_/ },
  { label: 'a Groq API key (gsk_…)', pattern: /gsk_[A-Za-z0-9]{20,}/ },
  { label: 'a private key (PEM)', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

/** Server-side variable names that hold credentials. */
const SECRET_NAME = /SECRET|PRIVATE|PASSWORD|TOKEN|API_KEY|SERVICE_ROLE/i;
/** Shorter values match too much ordinary text to be worth searching for. */
const MIN_SECRET_LENGTH = 16;

export interface Leak {
  file: string;
  /** What was found, without the value. */
  finding: string;
}

/** Public build variables whose names say they hold a secret: almost certainly a mistake. */
export function suspiciousPublicNames(env: Readonly<Record<string, string | undefined>>): string[] {
  return Object.keys(env)
    .filter((name) => name.startsWith('NEXT_PUBLIC_') && SECRET_NAME.test(name.slice(12)))
    .sort();
}

/**
 * Looks for secret markers, and for the value of any secret-looking variable in the build's
 * environment, in each output file.
 */
export function findLeaks(
  files: readonly { file: string; text: string }[],
  env: Readonly<Record<string, string | undefined>>,
): Leak[] {
  const secretValues = Object.entries(env)
    .filter(([name]) => !name.startsWith('NEXT_PUBLIC_') && SECRET_NAME.test(name))
    .filter((entry): entry is [string, string] => (entry[1]?.length ?? 0) >= MIN_SECRET_LENGTH);

  const leaks: Leak[] = [];
  for (const { file, text } of files) {
    for (const { label, pattern } of SECRET_MARKERS) {
      if (pattern.test(text)) leaks.push({ file, finding: label });
    }
    for (const [name, value] of secretValues) {
      if (text.includes(value)) leaks.push({ file, finding: `the value of ${name}` });
    }
  }
  return leaks;
}
