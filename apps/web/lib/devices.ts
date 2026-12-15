/**
 * Names for signed-in devices, from how their browsers describe themselves ("Chrome on
 * Windows"). Browsers can claim anything, so these are a guide for spotting a device you don't
 * recognise, never proof of what it is.
 */

// The first match wins: Edge and Opera also say "Chrome", Chrome also says "Safari", and iPhones
// say "like Mac OS X".
const BROWSERS: [RegExp, string][] = [
  [/\bEdg(e|A|iOS)?\//, 'Edge'],
  [/\b(OPR|Opera)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\b(Chrome|CriOS|Chromium)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
];

const SYSTEMS: [RegExp, string][] = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bWindows\b/, 'Windows'],
  [/\b(Macintosh|Mac OS X)\b/, 'macOS'],
  [/\bLinux\b/, 'Linux'],
];

function firstMatch(text: string, patterns: [RegExp, string][]): string | null {
  return patterns.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

/** "Chrome on Windows", "Safari on iPhone", "Firefox", "A device on Linux" or "Unknown device". */
export function describeDevice(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device';
  const browser = firstMatch(userAgent, BROWSERS);
  const system = firstMatch(userAgent, SYSTEMS);
  if (browser && system) return `${browser} on ${system}`;
  if (browser) return browser;
  if (system) return `A device on ${system}`;
  return 'Unknown device';
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
];

/** "Active now", "Active 3 hours ago", "Active yesterday". */
export function lastActive(iso: string, now: Date = new Date(), locale?: string): string {
  const age = now.getTime() - new Date(iso).getTime();
  if (!Number.isFinite(age) || age < 5 * 60_000) return 'Active now';
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  for (const [unit, size] of UNITS) {
    if (age >= size) return `Active ${format.format(-Math.floor(age / size), unit)}`;
  }
  return 'Active now';
}
