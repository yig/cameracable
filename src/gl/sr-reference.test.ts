import { describe, expect, it } from 'vitest';
import golden from './sr-golden.json';
import { referenceUpscale } from './sr-reference';
import { SR_WEIGHTS } from './sr-weights';

describe('referenceUpscale', () => {
  it('matches the PyTorch model on the golden image', () => {
    const out = referenceUpscale(golden.input, golden.width, golden.height, SR_WEIGHTS);
    expect(out.length).toBe(golden.output.length);
    let worst = 0;
    for (let i = 0; i < out.length; i++)
      worst = Math.max(worst, Math.abs(out[i]! - golden.output[i]!));
    expect(worst).toBeLessThan(1e-4);
  });

  it('keeps a flat image flat', () => {
    const out = referenceUpscale(new Array(16).fill(0.5), 4, 4, SR_WEIGHTS);
    for (const v of out) expect(Math.abs(v - 0.5)).toBeLessThan(0.02);
  });
});
