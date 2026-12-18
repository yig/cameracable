import { describe, expect, it } from 'vitest';
import { UNIT_SQUARE, type Quad } from './homography';
import { isConvex, parseQuad, roughAspect, toPixels } from './quad';

describe('isConvex', () => {
  it('accepts a convex quad and rejects a bow-tie', () => {
    expect(isConvex(UNIT_SQUARE)).toBe(true);
    const bowtie: Quad = [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ];
    expect(isConvex(bowtie)).toBe(false);
  });
});

describe('roughAspect', () => {
  it('measures a 16:9 frame in pixels', () => {
    expect(roughAspect(toPixels(UNIT_SQUARE, 1920, 1080))).toBeCloseTo(16 / 9, 9);
  });
});

describe('parseQuad', () => {
  it('parses eight numbers', () => {
    expect(parseQuad('0,0,1,0,1,1,0,1')).toEqual(UNIT_SQUARE);
  });

  it('rejects malformed or non-convex input', () => {
    expect(parseQuad(null)).toBeNull();
    expect(parseQuad('1,2,3')).toBeNull();
    expect(parseQuad('0,0,1,0,x,1,0,1')).toBeNull();
    expect(parseQuad('0,0,1,0,0,1,1,1')).toBeNull();
  });
});
