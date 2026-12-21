/**
 * The calibration page's patterns, shared by the page that shows them
 * (src/calibrate.ts) and the app that measures them (src/calibration/
 * measure.ts). Pure: shapes in normalized screen coordinates, (0,0) top left
 * to (1,1) bottom right, colours as sRGB values 0..1 (what the page draws).
 *
 * The page plays the phases in a fixed cycle, `HOLD_S` each, and cannot
 * hear the app, so every phase is in every cycle and the app recognizes
 * each phase from the camera image itself.
 *
 * - `white`: the whole screen white, to find and straighten the corners.
 * - Six windows of black over half the screen, three across and three down,
 *   each offset by a quarter (issue #28). Every pattern keeps about half
 *   the screen white, so the camera's auto exposure barely moves, and every
 *   spot is black in some window at least an eighth of the screen from the
 *   window's edge, where lens bloom from the white half barely reaches.
 * - `ramp`: grey patches for the camera's tone curve (#31).
 * - `colors`: primaries, secondaries, white and black for a colour matrix
 *   (#32).
 * - `squares`: slightly rotated black squares whose edges show the camera's
 *   blur (#30).
 *
 * Changes are 0.75 s apart, far below the 3 flashes a second that
 * photosensitivity guidelines warn about.
 */

export type Rgb = [number, number, number];

export interface Rect {
  /** Normalized screen coordinates. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  rgb: Rgb;
  /** Rotation about the centre, radians, in screen pixels (not normalized). */
  angle?: number;
}

export interface Phase {
  name: string;
  background: Rgb;
  rects: Rect[];
}

export const HOLD_S = 0.75;

const WHITE: Rgb = [1, 1, 1];
const BLACK: Rgb = [0, 0, 0];

/** Black window phases: axis and the start of the half-screen window. */
export const WINDOWS: { name: string; axis: 'x' | 'y'; start: number }[] = [
  { name: 'x0', axis: 'x', start: 0 },
  { name: 'x1', axis: 'x', start: 0.25 },
  { name: 'x2', axis: 'x', start: 0.5 },
  { name: 'y0', axis: 'y', start: 0 },
  { name: 'y1', axis: 'y', start: 0.25 },
  { name: 'y2', axis: 'y', start: 0.5 },
];

/**
 * Grey ramp: sRGB levels, in a 4 × 2 grid of patches (row by row), mixed
 * up so that no half of the screen is darker than the other (a sorted ramp
 * would look like a black window to the phase recognizer).
 */
export const RAMP_LEVELS = [0, 0.8, 0.4, 0.9, 0.7, 0.25, 1, 0.55];

/** Colour patches, 4 × 2 grid (row by row). */
export const COLOR_PATCHES: Rgb[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
  [1, 0, 1],
  [1, 1, 0],
  [0, 0, 0],
];

/** Patch grid for the ramp and colour phases: 4 columns, 2 rows, touching. */
export function patchRect(i: number): { x0: number; y0: number; x1: number; y1: number } {
  const col = i % 4;
  const row = Math.floor(i / 4);
  return { x0: col / 4, y0: row / 2, x1: (col + 1) / 4, y1: (row + 1) / 2 };
}

export const SQUARE_ANGLE = (5 * Math.PI) / 180;

/**
 * Squares for the blur measurement, on a screen of `aspect`: their centres
 * and their side as a fraction of the screen's height. 4 × 3 of them, or
 * 3 × 4 on an upright screen, a little over half the grid spacing wide so
 * there is white between them at any shape.
 */
export function squareGrid(aspect: number): { side: number; centers: [number, number][] } {
  const [cols, rows] = aspect >= 1 ? [4, 3] : [3, 4];
  const centers: [number, number][] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) centers.push([(c + 0.5) / cols, (r + 0.5) / rows]);
  }
  return { side: 0.54 * Math.min(1 / rows, aspect / cols), centers };
}

/** The squares phase for a screen of the given aspect (width / height). */
function squares(aspect: number): Rect[] {
  const { side: h, centers } = squareGrid(aspect);
  const w = h / aspect;
  return centers.map(([cx, cy]) => ({
    x0: cx - w / 2,
    y0: cy - h / 2,
    x1: cx + w / 2,
    y1: cy + h / 2,
    rgb: BLACK,
    angle: SQUARE_ANGLE,
  }));
}

/** All phases in cycle order, for a screen of the given aspect. */
export function phases(aspect: number): Phase[] {
  return [
    { name: 'white', background: WHITE, rects: [] },
    ...WINDOWS.map((w) => ({
      name: w.name,
      background: WHITE,
      rects: [
        w.axis === 'x'
          ? { x0: w.start, y0: 0, x1: w.start + 0.5, y1: 1, rgb: BLACK }
          : { x0: 0, y0: w.start, x1: 1, y1: w.start + 0.5, rgb: BLACK },
      ],
    })),
    {
      name: 'ramp',
      background: BLACK,
      rects: RAMP_LEVELS.map((v, i) => ({ ...patchRect(i), rgb: [v, v, v] as Rgb })),
    },
    {
      name: 'colors',
      background: BLACK,
      rects: COLOR_PATCHES.map((rgb, i) => ({ ...patchRect(i), rgb })),
    },
    { name: 'squares', background: WHITE, rects: squares(aspect) },
  ];
}

export const PHASE_COUNT = 10;
export const CYCLE_S = PHASE_COUNT * HOLD_S;

/** Colour (sRGB) of `phase` at normalized (u, v), on a screen of `aspect`. */
export function colorAt(phase: Phase, u: number, v: number, aspect: number): Rgb {
  let out = phase.background;
  for (const r of phase.rects) if (inside(r, u, v, aspect)) out = r.rgb;
  return out;
}

function inside(r: Rect, u: number, v: number, aspect: number): boolean {
  if (!r.angle) return u >= r.x0 && u < r.x1 && v >= r.y0 && v < r.y1;
  // Rotate the point into the rectangle's frame, in units of screen height.
  const cx = ((r.x0 + r.x1) / 2) * aspect;
  const cy = (r.y0 + r.y1) / 2;
  const dx = u * aspect - cx;
  const dy = v - cy;
  const c = Math.cos(-r.angle);
  const s = Math.sin(-r.angle);
  const x = dx * c - dy * s;
  const y = dx * s + dy * c;
  return Math.abs(x) <= ((r.x1 - r.x0) * aspect) / 2 && Math.abs(y) <= (r.y1 - r.y0) / 2;
}

/**
 * For a window phase: whether (u, v) is in the black window, and its
 * distance (normalized, along the window's axis) to the window's edge
 * inside the screen. The screen border is not an edge: nothing bright is
 * beyond it.
 */
export function windowAt(
  w: (typeof WINDOWS)[number],
  u: number,
  v: number,
): { black: boolean; distance: number } {
  const t = w.axis === 'x' ? u : v;
  const a = w.start;
  const b = w.start + 0.5;
  const black = t >= a && t < b;
  const edges = [a, b].filter((e) => e > 0 && e < 1);
  const distance = Math.min(...edges.map((e) => Math.abs(t - e)));
  return { black, distance };
}
