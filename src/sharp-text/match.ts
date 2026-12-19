/**
 * Comparing the ink of a text line in the camera image with the same text
 * drawn in candidate fonts.
 */

/**
 * Rows from the top of the highest ink to the bottom of the lowest, or null:
 * rows with at least two pixels more ink than not. Thresholding at half
 * keeps edges where they are under a symmetric blur, so a blurred line
 * measures as tall as a sharp one.
 */
export function inkRows(
  mask: ArrayLike<number>,
  width: number,
  height: number,
): [number, number] | null {
  const inked = (y: number) => {
    let n = 0;
    for (let x = 0; x < width; x++) if (mask[y * width + x]! > 0.5) n++;
    return n >= 2;
  };
  let top = 0;
  while (top < height && !inked(top)) top++;
  if (top === height) return null;
  let bottom = height - 1;
  while (bottom > top && !inked(bottom)) bottom--;
  return [top, bottom + 1];
}

/** Separable Gaussian blur with clamped edges. */
export function gaussianBlur(
  mask: ArrayLike<number>,
  width: number,
  height: number,
  sigma: number,
): Float32Array {
  const r = Math.ceil(2.5 * sigma);
  const k = Array.from({ length: 2 * r + 1 }, (_, i) =>
    Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)),
  );
  const sum = k.reduce((a, b) => a + b, 0);
  const g = k.map((v) => v / sum);
  const tmp = new Float32Array(width * height);
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++)
        s += g[i + r]! * mask[y * width + Math.min(width - 1, Math.max(0, x + i))]!;
      tmp[y * width + x] = s;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++)
        s += g[i + r]! * tmp[Math.min(height - 1, Math.max(0, y + i)) * width + x]!;
      out[y * width + x] = s;
    }
  }
  return out;
}

/** Blur widths (pixels) tried when matching a sharp rendering to the camera's blur. */
export const MATCH_BLURS = [0.5, 0.9, 1.4, 2.0];

/**
 * Blur widths to try when the camera's blur σ is known (measured by
 * calibration, issue #30): a narrow range around it, which is quicker and
 * keeps a bold font from matching a thin, blurrier stroke.
 */
export function blursAround(sigma: number): number[] {
  return [0.75, 1, 1.3].map((f) => Math.max(0.3, f * sigma));
}

/**
 * How well a sharp rendering explains the observed ink, once blurred like
 * the camera blurred it: the best correlation over the blur widths. Without
 * matching the blur, bold fonts win (their wide strokes look like blurred
 * thin ones).
 */
export function blurredMatch(
  observed: ArrayLike<number>,
  rendered: ArrayLike<number>,
  width: number,
  height: number,
  blurs: number[] = MATCH_BLURS,
): number {
  return Math.max(...blurs.map((s) => ncc(observed, gaussianBlur(rendered, width, height, s))));
}

/** Normalized cross-correlation of two same-sized images, -1..1. */
export function ncc(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = a.length;
  let ma = 0,
    mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i]!;
    mb += b[i]!;
  }
  ma /= n;
  mb /= n;
  let sab = 0,
    saa = 0,
    sbb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i]! - ma,
      db = b[i]! - mb;
    sab += da * db;
    saa += da * da;
    sbb += db * db;
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
}

/**
 * Pick one font per line. Lines mostly share a few fonts, so each line takes
 * the font that scores best over the whole page unless another is clearly
 * better for it (`margin`); a title in a different font keeps its own.
 * `scores[line][font]`, `weights[line]` (e.g. its character count).
 */
export function chooseFonts(scores: number[][], weights: number[], margin = 0.06): number[] {
  if (scores.length === 0) return [];
  const nf = scores[0]!.length;
  const total = new Array<number>(nf).fill(0);
  scores.forEach((row, l) => row.forEach((s, f) => (total[f] = total[f]! + s * weights[l]!)));
  const page = total.indexOf(Math.max(...total));
  return scores.map((row) => {
    const best = row.indexOf(Math.max(...row));
    return row[best]! - row[page]! > margin ? best : page;
  });
}

/**
 * Pages use a few text sizes, but each line's measured size wobbles a few
 * percent. Sizes of the same font within `tolerance` of each other become
 * their group's median, so lines of one size stay one size.
 */
export function harmonizeSizes(sizes: number[], fonts: string[], tolerance = 0.08): number[] {
  const out = [...sizes];
  for (const font of new Set(fonts)) {
    const idx = sizes.map((_, i) => i).filter((i) => fonts[i] === font);
    idx.sort((a, b) => sizes[a]! - sizes[b]!);
    let g = 0;
    while (g < idx.length) {
      let e = g + 1;
      // Chain neighbours within the tolerance, up to twice it overall.
      while (
        e < idx.length &&
        sizes[idx[e]!]! <= sizes[idx[e - 1]!]! * (1 + tolerance) &&
        sizes[idx[e]!]! <= sizes[idx[g]!]! * (1 + 2 * tolerance)
      ) {
        e++;
      }
      const group = idx.slice(g, e);
      const median = sizes[group[Math.floor(group.length / 2)]!]!;
      for (const i of group) out[i] = median;
      g = e;
    }
  }
  return out;
}

/**
 * Where a word's ink really starts (side 'start') or ends ('end'), in mask
 * columns, within columns [x0, x1). OCR boxes at a line's ends sometimes
 * reach out to a screen edge or rule: ink there separated from the rest by
 * a gap of at least `minGap` columns is left out. Returns the column of the
 * first (or one past the last) inked column kept, or the original bound if
 * the word has no ink.
 */
export function inkBound(
  mask: ArrayLike<number>,
  width: number,
  height: number,
  x0: number,
  x1: number,
  side: 'start' | 'end',
  minGap: number,
): number {
  const lo = Math.max(0, x0),
    hi = Math.min(width, x1);
  const inked: number[] = [];
  for (let x = lo; x < hi; x++) {
    let any = false;
    for (let y = 0; y < height && !any; y++) any = mask[y * width + x]! > 0.5;
    if (any) inked.push(x);
  }
  if (inked.length === 0) return side === 'start' ? x0 : x1;
  if (side === 'start') {
    let k = 0;
    // Skip outer runs followed by a wide gap.
    for (let i = 1; i < inked.length; i++) if (inked[i]! - inked[i - 1]! > minGap) k = i;
    // Only drop ink well outside the word: the last wide gap must leave most of it.
    const first = inked.length - k >= inked.length / 2 ? inked[k]! : inked[0]!;
    return first;
  }
  let k = inked.length - 1;
  for (let i = inked.length - 2; i >= 0; i--) if (inked[i + 1]! - inked[i]! > minGap) k = i;
  const last = k + 1 >= inked.length / 2 ? inked[k]! : inked.at(-1)!;
  return last + 1;
}

/**
 * blurredMatch restricted to columns [x0, x1) of two same-sized masks: how
 * well one word of a rendered line explains the camera's ink there. Columns
 * without ink in either score 0, so an icon read as a letter fails.
 */
export function columnMatch(
  observed: ArrayLike<number>,
  rendered: ArrayLike<number>,
  width: number,
  height: number,
  x0: number,
  x1: number,
  blurs: number[] = MATCH_BLURS,
): number {
  const a = Math.max(0, Math.floor(x0)),
    b = Math.min(width, Math.ceil(x1));
  const w = b - a;
  if (w < 2) return 0;
  const o = new Float32Array(w * height),
    r = new Float32Array(w * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < w; x++) {
      o[y * w + x] = observed[y * width + a + x]!;
      r[y * w + x] = rendered[y * width + a + x]!;
    }
  }
  return blurredMatch(o, r, w, height, blurs);
}

/**
 * Which words of a line to redraw, given which ones passed verification:
 * failures at the ends (icons, a neighbouring pane read into the line) are
 * dropped, but one in the middle leaves the whole line alone (null), since
 * a half-redrawn line looks worse than either. Returns [first, end).
 */
export function verifiedSpan(ok: boolean[]): [number, number] | null {
  const first = ok.indexOf(true);
  const last = ok.lastIndexOf(true);
  if (first < 0 || ok.slice(first, last + 1).includes(false)) return null;
  return [first, last + 1];
}
