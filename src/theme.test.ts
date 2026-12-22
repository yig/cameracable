import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./theme.css', import.meta.url), 'utf8');

/** The hex colours a block of the style sheet defines. */
function colours(block: string): Record<string, string> {
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!]),
  );
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
}

const split = css.indexOf('@media (prefers-color-scheme: dark)');
const light = colours(css.slice(0, split));
const dark = { ...light, ...colours(css.slice(split)) };

const pairs: [string[], string[]][] = [
  [
    ['text', 'muted', 'accent', 'ok', 'warn'],
    ['case', 'panel'],
  ],
  [
    ['key-text', 'key-lit'],
    ['key', 'key-hover'],
  ],
  [['phosphor', 'amber', 'alarm'], ['tube']],
];

describe.each([
  ['light', light],
  ['dark', dark],
])('the %s colours', (_, scheme) => {
  it('are readable (contrast of at least 4.5:1)', () => {
    for (const [texts, grounds] of pairs) {
      for (const text of texts) {
        for (const ground of grounds) {
          expect(contrast(scheme[text]!, scheme[ground]!), `${text} on ${ground}`).toBeGreaterThan(
            4.5,
          );
        }
      }
    }
    for (const ground of ['hot', 'hot-hover']) {
      expect(contrast('#ffffff', scheme[ground]!), `white on ${ground}`).toBeGreaterThan(4.5);
    }
  });
});
