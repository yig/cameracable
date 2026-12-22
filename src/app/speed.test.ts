import { describe, expect, it } from 'vitest';
import { SpeedGovernor } from './speed';

/** Feed `seconds` of a 30 fps camera, rendering every `every`th frame. */
function run(g: SpeedGovernor, seconds: number, every: number, t0 = 0): boolean[] {
  const out: boolean[] = [];
  for (let f = 0; f < seconds * 30; f++) {
    if (f % every === 0) out.push(g.frame(t0 + (f * 1000) / 30, f));
  }
  return out;
}

describe('SpeedGovernor', () => {
  it('never sheds while every camera frame is rendered', () => {
    expect(run(new SpeedGovernor(), 10, 1)).not.toContain(true);
  });

  it('sheds once per window while frames are dropped', () => {
    const sheds = run(new SpeedGovernor(), 10, 2).filter(Boolean).length;
    expect(sheds).toBe(3);
  });

  it('keeps the steps while a 60 fps camera is rendered at 30, but not at 20', () => {
    const sheds = (every: number) => {
      const g = new SpeedGovernor();
      let n = 0;
      for (let f = 0; f < 600; f += every) if (g.frame((f * 1000) / 60, f)) n++;
      return n;
    };
    expect(sheds(2)).toBe(0);
    expect(sheds(3)).toBeGreaterThan(0);
  });

  it('never sheds without a presented-frame count', () => {
    const g = new SpeedGovernor();
    for (let i = 0; i < 300; i++) expect(g.frame(i * 100, undefined)).toBe(false);
  });

  it('ignores a slow camera', () => {
    const g = new SpeedGovernor();
    let shed = false;
    // 3 fps camera, half its frames rendered.
    for (let f = 0; f < 60; f++) if (f % 2 === 0) shed ||= g.frame((f * 1000) / 3, f);
    expect(shed).toBe(false);
  });
});
