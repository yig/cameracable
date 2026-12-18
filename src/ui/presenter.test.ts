import { describe, expect, it } from 'vitest';
import { pickPresentationScreen } from './presenter';

describe('pickPresentationScreen', () => {
  it('picks a display other than the current one', () => {
    expect(
      pickPresentationScreen([
        { index: 0, label: 'Laptop', current: true },
        { index: 1, label: 'Projector', current: false },
      ]),
    ).toBe(1);
  });

  it('returns null with a single display', () => {
    expect(pickPresentationScreen([{ index: 0, label: 'Laptop', current: true }])).toBeNull();
    expect(pickPresentationScreen([])).toBeNull();
  });
});
