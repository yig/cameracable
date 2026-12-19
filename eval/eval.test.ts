/**
 * Detection benchmark. Run with `npm run eval`. Prints a table and fails if
 * the synthetic scenes (excluding known limitations) miss the thresholds.
 */
import { describe, expect, it } from 'vitest';
import { estimateAspect } from '../src/geometry/aspect';
import type { Quad } from '../src/geometry/homography';
import { locateScreen } from '../src/detect/pipeline';
import { cornerError, renderScene } from '../src/detect/synthetic';
import type { GrayImage } from '../src/detect/image';
import { realCases } from './real';
import { syntheticScenes } from './scenes';

/** Corner error (full-resolution pixels) that counts as a success. */
const SUCCESS_PX = 2;

interface Row {
  name: string;
  found: boolean;
  refined: boolean;
  errorPx: number;
  aspectErr: number;
  note: string;
}

function evaluate(
  name: string,
  image: GrayImage,
  truth: Quad,
  aspect: number | undefined,
  note = '',
): Row {
  const r = locateScreen(image);
  if (!r) return { name, found: false, refined: false, errorPx: Infinity, aspectErr: NaN, note };
  const e = estimateAspect(r.quad, image.width, image.height);
  return {
    name,
    found: true,
    refined: r.refined,
    errorPx: cornerError(r.quad, truth),
    aspectErr: aspect && e ? Math.abs(e.aspect / aspect - 1) : NaN,
    note,
  };
}

function report(title: string, rows: Row[]): void {
  const fmt = (r: Row) =>
    [
      r.name.padEnd(40),
      (r.found ? (r.refined ? 'refined' : 'coarse') : 'MISSED').padEnd(8),
      (Number.isFinite(r.errorPx) ? r.errorPx.toFixed(2) : '—').padStart(7),
      (Number.isFinite(r.aspectErr) ? `${(r.aspectErr * 100).toFixed(1)}%` : '—').padStart(7),
      r.note ? `  (${r.note})` : '',
    ].join(' ');
  const lines = [
    `\n${title}`,
    `${'scene'.padEnd(40)} ${'result'.padEnd(8)} ${'err px'.padStart(7)} ${'aspect'.padStart(7)}`,
    ...rows.map(fmt),
  ];
  console.log(lines.join('\n'));
}

describe('detection benchmark', () => {
  it('meets thresholds on synthetic scenes', () => {
    const rows = syntheticScenes().map((s) =>
      evaluate(s.name, renderScene(s.options), s.truth, s.aspect, s.expectedFailure ?? ''),
    );
    report('Synthetic scenes (1280x720)', rows);
    const scored = rows.filter((r) => !r.note);
    const ok = scored.filter((r) => r.errorPx < SUCCESS_PX);
    const errors = scored.map((r) => r.errorPx).sort((a, b) => a - b);
    const median = errors[Math.floor(errors.length / 2)]!;
    const aspects = scored.map((r) => r.aspectErr).filter(Number.isFinite);
    const maxAspect = Math.max(...aspects);
    console.log(
      `\n${ok.length}/${scored.length} within ${SUCCESS_PX} px; median error ${median.toFixed(2)} px; ` +
        `worst aspect error ${(maxAspect * 100).toFixed(1)}%`,
    );
    expect(ok.length).toBe(scored.length);
    expect(median).toBeLessThan(0.75);
    expect(maxAspect).toBeLessThan(0.03);
  }, 120_000);

  it('reports on real photos in eval/real (if any)', () => {
    const cases = realCases(new URL('./real', import.meta.url).pathname);
    if (cases.length === 0) {
      console.log('\nNo real photos in eval/real yet (see eval/real/README.md).');
      return;
    }
    report(
      'Real photos',
      cases.map((c) => evaluate(c.name, c.image, c.truth, c.aspect)),
    );
  }, 120_000);
});
