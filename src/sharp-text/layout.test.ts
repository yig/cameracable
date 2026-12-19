import { describe, expect, it } from 'vitest';
import { linesFromOcr, type OcrPage } from './layout';

const bbox = (x0: number, y0: number, x1: number, y1: number) => ({ x0, y0, x1, y1 });

describe('linesFromOcr', () => {
  it('normalizes confident lines and drops the rest', () => {
    const page: OcrPage = {
      blocks: [
        {
          paragraphs: [
            {
              lines: [
                {
                  text: 'Hello world\n',
                  confidence: 92,
                  bbox: bbox(10, 20, 110, 40),
                  baseline: bbox(10, 36, 110, 38),
                  words: [
                    { text: '|', confidence: 60, bbox: bbox(2, 5, 4, 60) },
                    { text: 'Hello', confidence: 95, bbox: bbox(10, 20, 55, 40) },
                    { text: 'big', confidence: 90, bbox: bbox(60, 10, 75, 70) },
                    { text: 'world', confidence: 90, bbox: bbox(80, 20, 110, 40) },
                  ],
                },
                {
                  text: 'smudge',
                  confidence: 40,
                  bbox: bbox(10, 60, 80, 80),
                  baseline: bbox(10, 76, 80, 76),
                  words: [{ text: 'smudge', confidence: 40, bbox: bbox(10, 60, 80, 80) }],
                },
              ],
            },
          ],
        },
      ],
    };
    const lines = linesFromOcr(page, 200, 100);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.text).toBe('Hello big world');
    expect(lines[0]!.box).toEqual({ x0: 0.05, y0: 0.2, x1: 0.55, y1: 0.4 });
    expect(lines[0]!.baseline[0]).toBeCloseTo(0.36);
    expect(lines[0]!.baseline[1]).toBeCloseTo(0.38);
    // The tall "|" (a screen edge) is dropped; the tall word is clamped.
    expect(lines[0]!.words.map((w) => w.text)).toEqual(['Hello', 'big', 'world']);
    expect(lines[0]!.words[1]!.box.y0).toBeCloseTo(0.2);
    expect(lines[0]!.words[1]!.box.y1).toBeCloseTo(0.4);
    expect(lines[0]!.words[2]!.box.x0).toBeCloseTo(0.4);
  });
});

describe('linesFromOcr edge symbols', () => {
  it('trims a quote mark glued to the first word across a gap', () => {
    const sym = (text: string, x0: number, x1: number) => ({ text, bbox: bbox(x0, 20, x1, 40) });
    const page: OcrPage = {
      blocks: [
        {
          paragraphs: [
            {
              lines: [
                {
                  text: '"Hire them',
                  confidence: 90,
                  bbox: bbox(2, 20, 110, 40),
                  baseline: bbox(2, 36, 110, 36),
                  words: [
                    {
                      text: '"Hire',
                      confidence: 80,
                      bbox: bbox(2, 20, 60, 40),
                      symbols: [
                        sym('"', 2, 5),
                        sym('H', 20, 30),
                        sym('i', 31, 35),
                        sym('r', 36, 45),
                        sym('e', 46, 60),
                      ],
                    },
                    {
                      text: '"them"',
                      confidence: 90,
                      bbox: bbox(66, 20, 110, 40),
                      symbols: [
                        sym('"', 66, 69),
                        sym('t', 70, 80),
                        sym('h', 81, 90),
                        sym('e', 91, 100),
                        sym('m', 101, 106),
                        sym('"', 107, 110),
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const [line] = linesFromOcr(page, 200, 100);
    expect(line!.text).toBe('Hire "them"'); // real quotes, close to their letters, stay
    expect(line!.box.x0).toBeCloseTo(0.1);
  });
});
