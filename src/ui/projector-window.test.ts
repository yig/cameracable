import { describe, expect, it } from 'vitest';
import { popupFeatures } from './projector-window';

describe('popupFeatures', () => {
  it('places the popup on the given display, rounded to whole pixels', () => {
    expect(popupFeatures({ left: 1920, top: 0.4, width: 1280.6, height: 800 })).toBe(
      'popup,left=1920,top=0,width=1281,height=800,fullscreen',
    );
  });

  it('falls back to a default size', () => {
    expect(popupFeatures()).toBe('popup,width=1280,height=720');
  });
});
