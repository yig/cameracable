import { squareToQuad, type Quad } from './homography';

export interface AspectEstimate {
  /** Width / height of the physical screen. */
  aspect: number;
  /** Focal length in pixels used for the estimate. */
  focal: number;
  /** True if the focal length was solved from the quad, false if assumed. */
  focalSolved: boolean;
}

export interface NamedRatio {
  label: string;
  value: number;
}

/** Common screen shapes (landscape); portrait versions are their inverses. */
export const COMMON_RATIOS: readonly NamedRatio[] = [
  { label: '16:9', value: 16 / 9 },
  { label: '16:10', value: 16 / 10 },
  { label: '3:2', value: 3 / 2 },
  { label: '4:3', value: 4 / 3 },
  { label: '5:4', value: 5 / 4 },
  { label: '1:1', value: 1 },
  { label: '19.5:9', value: 19.5 / 9 },
  { label: '20:9', value: 20 / 9 },
  { label: '21:9', value: 21 / 9 },
];

/**
 * Typical focal length (pixels) when it cannot be solved: about a 70°
 * horizontal field of view, like most phone and laptop cameras.
 */
export function defaultFocal(width: number, height: number): number {
  return 0.72 * Math.max(width, height);
}

/**
 * Aspect ratio of the rectangle seen as `quadPx` (pixels, TL TR BR BL) by a
 * pinhole camera with square pixels and its principal point at the image
 * centre. The focal length comes from requiring the rectangle's sides to be
 * perpendicular in 3D; when perspective is too weak for that to be reliable,
 * a typical focal length is assumed (which then barely affects the result).
 */
export function estimateAspect(quadPx: Quad, width: number, height: number): AspectEstimate | null {
  const cx = width / 2;
  const cy = height / 2;
  const centred = quadPx.map(([x, y]) => [x - cx, y - cy]) as unknown as Quad;
  const h = squareToQuad(centred);
  if (!h) return null;
  // Columns of H: images of the rectangle's x and y directions.
  const [x1, y1, z1] = [h[0], h[3], h[6]];
  const [x2, y2, z2] = [h[1], h[4], h[7]];

  const fallback = defaultFocal(width, height);
  const diag = Math.hypot(width, height);
  let focal = fallback;
  let focalSolved = false;
  // Orthogonality of K⁻¹h1 and K⁻¹h2 with K = diag(f, f, 1):
  // (x1 x2 + y1 y2) / f² + z1 z2 = 0.
  // Only trust it when both vanishing points are well within reach
  // (strong enough perspective); otherwise f is ill-conditioned.
  const zz = z1 * z2;
  if (Math.abs(z1) * diag > 0.05 && Math.abs(z2) * diag > 0.05 && Math.abs(zz) > 1e-12) {
    const f2 = -(x1 * x2 + y1 * y2) / zz;
    if (f2 > 0) {
      const f = Math.sqrt(f2);
      if (f > 0.3 * diag && f < 4 * diag) {
        focal = f;
        focalSolved = true;
      }
    }
  }

  const n1 = Math.hypot(x1 / focal, y1 / focal, z1);
  const n2 = Math.hypot(x2 / focal, y2 / focal, z2);
  if (n2 === 0) return null;
  return { aspect: n1 / n2, focal, focalSolved };
}

/**
 * Snap to the nearest common ratio (either orientation) if within
 * `tolerance` (relative); otherwise return the estimate unchanged.
 */
export function snapAspect(
  aspect: number,
  tolerance = 0.04,
): { value: number; label: string | null } {
  let best: { value: number; label: string } | null = null;
  let bestErr = Infinity;
  for (const r of COMMON_RATIOS) {
    for (const [value, label] of [
      [r.value, r.label],
      [1 / r.value, r.label.split(':').reverse().join(':')],
    ] as const) {
      const err = Math.abs(Math.log(aspect / value));
      if (err < bestErr) {
        bestErr = err;
        best = { value, label };
      }
    }
  }
  return best && bestErr <= Math.log(1 + tolerance) ? best : { value: aspect, label: null };
}
