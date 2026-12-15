import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';

/** The WCAG 2.2 A and AA rules the accessibility checks run. */
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/**
 * Serious and critical issues axe finds on the page, once its transitions have ended; only
 * within `include` when given (an open modal dialog, whose page behind is inert and dimmed).
 */
export async function seriousViolations(page: Page, exclude: string[] = [], include?: string) {
  // Transitions end first: a menu fading in would be measured half faded. An element just
  // shown may start its animation a frame or two later (a menu sets its open state once it is
  // placed), so look again after each wait until two frames pass with none running.
  await page.evaluate(async () => {
    const frames = () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      });
    for (let round = 0; round < 20; round += 1) {
      await frames();
      const running = document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .filter((animation) => animation.playState === 'running');
      if (running.length === 0) break;
      await Promise.all(running.map((animation) => animation.finished.catch(() => undefined)));
    }
    // And an open menu, list or dialog has faded all the way in (measured, not assumed: its
    // fade isn't always among the animations listed when the scan starts).
    const opaque = () =>
      [...document.querySelectorAll('[role="menu"], [role="listbox"], [role="dialog"]')].every(
        (element) => {
          for (let node: Element | null = element; node; node = node.parentElement) {
            if (getComputedStyle(node).opacity !== '1') return false;
          }
          return true;
        },
      );
    for (let round = 0; round < 60 && !opaque(); round += 1) await frames();
  });
  let builder = new AxeBuilder({ page }).withTags(WCAG_TAGS);
  if (include !== undefined) builder = builder.include(include);
  for (const selector of exclude) builder = builder.exclude(selector);
  const results = await builder.analyze();
  return results.violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map((violation) => ({
      id: violation.id,
      help: violation.help,
      targets: violation.nodes.map((node) => node.target.join(' ')),
    }));
}

/** Starts the page in a theme. */
export async function useTheme(page: Page, theme: 'dark' | 'light') {
  await page.addInitScript((value) => {
    // Not in the code sandbox's frame, which has no origin and no storage.
    if (self.origin !== 'null') localStorage.setItem('nexus-theme', value);
  }, theme);
}

/**
 * The contrast of a control's focus ring against what is behind it (WCAG 1.4.11 asks 3:1),
 * once it has keyboard focus; null if it shows no ring. The ring may be drawn around another
 * element (`ringOn`), such as the card of a radio button. axe doesn't measure focus rings.
 */
export async function focusRingContrast(
  control: Locator,
  ringOn: Locator = control,
): Promise<number | null> {
  // Focus from the keyboard, so the browser shows the ring as for a keyboard user.
  await control.page().keyboard.press('Tab');
  await control.focus();
  if (!(await control.evaluate((element) => element.matches(':focus-visible')))) {
    throw new Error('No keyboard focus');
  }
  return ringOn.evaluate(async (element) => {
    // The ring fades in: measured once it has.
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (context === null) throw new Error('No canvas');
    /** Paints colours over each other, the first at the bottom: what the eye sees. */
    const paint = (colours: string[]) => {
      context.clearRect(0, 0, 1, 1);
      for (const colour of ['#fff', ...colours]) {
        context.fillStyle = colour;
        context.fillRect(0, 0, 1, 1);
      }
      const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
      return [r, g, b];
    };
    const luminance = (rgb: number[]) => {
      const [r = 0, g = 0, b = 0] = rgb.map((value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };

    // The ring: the box shadow with the widest spread (Tailwind's ring is one).
    const shadows = getComputedStyle(element).boxShadow.split(/,(?![^(]*\))/u);
    let ring: { colour: string; spread: number } | null = null;
    for (const shadow of shadows) {
      const colour = /^(?:rgba?|oklab|oklch|color|lab|lch)\([^)]*\)/u.exec(shadow.trim())?.[0];
      const lengths = shadow.replace(colour ?? '', '').match(/-?[\d.]+px/gu) ?? [];
      const spread = Number.parseFloat(lengths[3] ?? '0');
      if (colour !== undefined && spread > (ring?.spread ?? 0)) ring = { colour, spread };
    }
    if (ring === null) return null;

    // Behind it: the backgrounds of the control's ancestors, from the page up.
    const layers: string[] = [];
    for (let node = element.parentElement; node !== null; node = node.parentElement) {
      layers.unshift(getComputedStyle(node).backgroundColor);
    }
    const behind = luminance(paint(layers));
    const shown = luminance(paint([...layers, ring.colour]));
    const [light, dark] = behind > shown ? [behind, shown] : [shown, behind];
    return (light + 0.05) / (dark + 0.05);
  });
}
