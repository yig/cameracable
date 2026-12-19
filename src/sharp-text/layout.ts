/**
 * Text lines found by OCR, in normalized image coordinates ((0,0) top-left,
 * (1,1) bottom-right) so a layout found on one image size draws at any other.
 */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type Rgb = [number, number, number];

export interface Word {
  text: string;
  box: Box;
}

export interface TextLine {
  text: string;
  box: Box;
  /** Height of the baseline at the line's left and right ends. */
  baseline: [number, number];
  words: Word[];
  /** 0..1 */
  confidence: number;
}

/** A line with the look found for it: drawn over the camera image. */
export interface StyledLine extends TextLine {
  /** CSS font family list, e.g. `"Georgia", serif`. */
  family: string;
  weight: 400 | 700;
  /** Font size as a fraction of the image height. */
  size: number;
  ink: Rgb;
  /** Background at the line's left and right ends (slides often have gradients). */
  background: [Rgb, Rgb];
}

/** The parts of a Tesseract.js result used here (pixel coordinates). */
export interface OcrPage {
  blocks:
    | {
        paragraphs: {
          lines: {
            text: string;
            confidence: number;
            bbox: { x0: number; y0: number; x1: number; y1: number };
            baseline: { x0: number; y0: number; x1: number; y1: number };
            words: {
              text: string;
              confidence: number;
              bbox: { x0: number; y0: number; x1: number; y1: number };
              symbols?: {
                text: string;
                bbox: { x0: number; y0: number; x1: number; y1: number };
              }[];
            }[];
          }[];
        }[];
      }[]
    | null;
}

/**
 * Lines from a Tesseract.js page, normalized by the image size. Lines below
 * `minConfidence`, or with no word left after dropping low-confidence ones,
 * are left out: they stay as the camera shows them.
 */
export function linesFromOcr(
  page: OcrPage,
  width: number,
  height: number,
  minConfidence = 0.75,
): TextLine[] {
  const norm = (b: { x0: number; y0: number; x1: number; y1: number }): Box => ({
    x0: b.x0 / width,
    y0: b.y0 / height,
    x1: b.x1 / width,
    y1: b.y1 / height,
  });
  const out: TextLine[] = [];
  for (const block of page.blocks ?? []) {
    for (const para of block.paragraphs) {
      for (const line of para.lines) {
        const confidence = line.confidence / 100;
        const kept = line.words.filter((w) => w.text.trim() !== '');
        if (kept.length > 0) {
          kept[0] = trimDetached(kept[0]!, 'start');
          kept[kept.length - 1] = trimDetached(kept[kept.length - 1]!, 'end');
        }
        let words = kept
          .filter((w) => w.text.trim() !== '')
          .map((w) => ({ text: w.text.trim(), box: norm(w.bbox) }));
        words = dropTallWords(words);
        if (confidence < minConfidence || words.length === 0) continue;
        const box = {
          x0: Math.min(...words.map((w) => w.box.x0)),
          y0: Math.min(...words.map((w) => w.box.y0)),
          x1: Math.max(...words.map((w) => w.box.x1)),
          y1: Math.max(...words.map((w) => w.box.y1)),
        };
        // Tesseract's baseline runs between two points; extend it to the box ends.
        const b = line.baseline;
        const slope = b.x1 !== b.x0 ? (b.y1 - b.y0) / (b.x1 - b.x0) : 0;
        const at = (x: number) => (b.y0 + slope * (x * width - b.x0)) / height;
        out.push({
          text: words.map((w) => w.text).join(' '),
          box,
          baseline: [at(box.x0), at(box.x1)],
          words,
          confidence,
        });
      }
    }
  }
  return out;
}

/**
 * Words far taller than the line's typical word: a screen edge or rule next
 * to the text, read as "|", is dropped (left as the camera shows it) when it
 * starts or ends the line, as is a lone "|" there; a real word with a bad box keeps its place, its box
 * clamped to the typical word's height.
 */
function dropTallWords(words: Word[]): Word[] {
  const mid = [...words].sort((a, b) => a.box.y1 - a.box.y0 - (b.box.y1 - b.box.y0))[
    Math.floor((words.length - 1) / 2)
  ];
  if (!mid) return words;
  const limit = 1.5 * (mid.box.y1 - mid.box.y0);
  const tall = (w: Word) => w.box.y1 - w.box.y0 > limit;
  const symbol = (w: Word) => !/[\p{L}\p{N}]/u.test(w.text);
  const edge = (w: Word) => w.text === '|' || (tall(w) && symbol(w));
  let start = 0,
    end = words.length;
  while (start < end && edge(words[start]!)) start++;
  while (end > start && edge(words[end - 1]!)) end--;
  return words.slice(start, end).map((w) =>
    tall(w)
      ? {
          text: w.text,
          box: {
            x0: w.box.x0,
            x1: w.box.x1,
            y0: Math.max(w.box.y0, mid.box.y0),
            y1: Math.min(w.box.y1, mid.box.y1),
          },
        }
      : w,
  );
}

type OcrWord = NonNullable<
  OcrPage['blocks']
>[number]['paragraphs'][number]['lines'][number]['words'][number];

/**
 * A screen edge just before or after a line can be read as a quote mark or
 * bar glued to its first or last word ('"Hire'). Drop such symbols when a
 * gap wider than a third of the word's height separates them from the rest.
 */
function trimDetached(word: OcrWord, side: 'start' | 'end'): OcrWord {
  const symbols = [...(word.symbols ?? [])];
  if (symbols.length < 2) return word;
  const h = word.bbox.y1 - word.bbox.y0;
  const letter = /[\p{L}\p{N}]/u;
  let changed = false;
  while (symbols.length > 1) {
    const [edge, next] =
      side === 'start' ? [symbols[0]!, symbols[1]!] : [symbols.at(-1)!, symbols.at(-2)!];
    const gap = side === 'start' ? next.bbox.x0 - edge.bbox.x1 : edge.bbox.x0 - next.bbox.x1;
    if (letter.test(edge.text) || gap < h / 3) break;
    if (side === 'start') symbols.shift();
    else symbols.pop();
    changed = true;
  }
  if (!changed) return word;
  return {
    ...word,
    text: symbols.map((s) => s.text).join(''),
    symbols,
    bbox: {
      x0: Math.min(...symbols.map((s) => s.bbox.x0)),
      y0: Math.min(...symbols.map((s) => s.bbox.y0)),
      x1: Math.max(...symbols.map((s) => s.bbox.x1)),
      y1: Math.max(...symbols.map((s) => s.bbox.y1)),
    },
  };
}
