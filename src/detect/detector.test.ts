import { describe, expect, it } from 'vitest';
import type { Quad } from '../geometry/homography';
import { detectScreen } from './detector';
import { cornerError, renderScene, type SceneOptions } from './synthetic';

const W = 480;
const H = 270;

const tilted: Quad = [
  [80, 50],
  [380, 30],
  [410, 230],
  [60, 210],
];

const slides: SceneOptions['content'] = [
  [0, 0, 1, 0.12], // dark-gray title bar along the top edge
  [0.08, 0.2, 0.6, 0.25],
  [0.08, 0.3, 0.7, 0.35],
  [0.1, 0.5, 0.25, 0.9],
  [0.4, 0.6, 0.55, 0.9],
];

function detect(o: Partial<SceneOptions> & { screen: Quad }) {
  const img = renderScene({ width: W, height: H, ...o });
  return detectScreen(img);
}

/** Error in pixels of the detection image. */
function errorPx(found: Quad | null, truth: Quad): number {
  expect(found).not.toBeNull();
  return cornerError(found!, truth.map(([x, y]) => [x / W, y / H]) as unknown as Quad, W, H);
}

describe('detectScreen', () => {
  // Tolerances are in detection pixels (480 px wide). Sub-pixel edge
  // refinement (issue #8) will tighten them.
  it('finds a plain bright quad to within 1.5 px', () => {
    const d = detect({ screen: tilted });
    expect(d.confidence).toBeGreaterThan(0.6);
    expect(errorPx(d.quad, tilted)).toBeLessThan(1.5);
  });

  it('finds a screen showing slides with dark content', () => {
    const d = detect({ screen: tilted, content: slides, contentLevel: 70 });
    expect(errorPx(d.quad, tilted)).toBeLessThan(2);
  });

  it('recovers the virtual corners of a phone with rounded corners', () => {
    const phone: Quad = [
      [190, 40],
      [300, 50],
      [290, 250],
      [180, 235],
    ];
    const d = detect({ screen: phone, cornerRadius: 0.12 });
    expect(errorPx(d.quad, phone)).toBeLessThan(2);
  });

  it('includes dim status and navigation bars in a phone screen', () => {
    const phone: Quad = [
      [190, 30],
      [300, 40],
      [290, 250],
      [180, 235],
    ];
    const d = detect({
      screen: phone,
      cornerRadius: 0.09,
      bezel: 0.02,
      contentLevel: 60,
      content: [
        [0, 0, 1, 0.08],
        [0, 0.9, 1, 1],
      ],
    });
    expect(errorPx(d.quad, phone)).toBeLessThan(1.5);
  });

  it('includes a dark title bar against a lit wall', () => {
    const d = detect({
      screen: tilted,
      background: 140,
      screenLevel: 235,
      bezel: 0.025,
      content: [[0, 0, 1, 0.08]],
      contentLevel: 70,
    });
    expect(errorPx(d.quad, tilted)).toBeLessThan(1.5);
  });

  it('finds a dark-mode screen from its edges', () => {
    const d = detect({
      screen: tilted,
      screenLevel: 45,
      content: [[0.1, 0.2, 0.6, 0.24]],
      contentLevel: 200,
    });
    expect(errorPx(d.quad, tilted)).toBeLessThan(1.5);
  });

  it('finds a screen as bright as the wall behind it from its edges', () => {
    const d = detect({
      screen: tilted,
      background: 230,
      floor: [0.92, 110],
      screenLevel: 240,
      bezel: 0.005,
      content: slides,
      contentLevel: 70,
    });
    // The 1.5 px bezel blurs into the edge at this size; the full-resolution
    // refinement then settles it (see the benchmark's bright-wall scene).
    expect(errorPx(d.quad, tilted)).toBeLessThan(4);
  });

  it('copes with a lit room (bright background) and a dark bezel', () => {
    const d = detect({ screen: tilted, background: 140, screenLevel: 235, bezel: 0.03, noise: 6 });
    expect(errorPx(d.quad, tilted)).toBeLessThan(1.5);
  });

  it('prefers the screen over a small bright lamp', () => {
    const d = detect({ screen: tilted, distractors: [[430, 10, 470, 60, 255]] });
    expect(errorPx(d.quad, tilted)).toBeLessThan(1.5);
  });

  it('reports nothing for an empty dark scene', () => {
    const img = renderScene({
      width: W,
      height: H,
      // A screen entirely outside the frame.
      screen: [
        [-500, -500],
        [-400, -500],
        [-400, -400],
        [-500, -400],
      ],
      noise: 8,
    });
    expect(detectScreen(img).quad).toBeNull();
  });

  it('returns corners in TL, TR, BR, BL order in normalized coordinates', () => {
    const d = detect({ screen: tilted });
    const [tl, tr, br, bl] = d.quad!;
    expect(tl[0]).toBeLessThan(tr[0]);
    expect(bl[0]).toBeLessThan(br[0]);
    expect(tl[1]).toBeLessThan(bl[1]);
    expect(tr[1]).toBeLessThan(br[1]);
    for (const [x, y] of d.quad!) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(1);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(1);
    }
  });
});
