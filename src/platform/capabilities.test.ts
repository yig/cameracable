import { describe, expect, it } from 'vitest';
import { detectCapabilities, missingRequired, type DetectionEnv } from './capabilities';

function env(overrides: Partial<DetectionEnv> = {}): DetectionEnv {
  return {
    isSecureContext: true,
    navigator: { mediaDevices: { getUserMedia: () => undefined } },
    createCanvas: () => ({ getContext: () => ({}) }),
    hasWorker: true,
    hasFullscreen: true,
    hasVideoFrameCallback: true,
    hasScreenDetails: false,
    ...overrides,
  };
}

describe('detectCapabilities', () => {
  it('reports nothing missing in a capable browser', () => {
    expect(missingRequired(detectCapabilities(env()))).toEqual([]);
  });

  it('flags an insecure context as missing', () => {
    const missing = missingRequired(detectCapabilities(env({ isSecureContext: false })));
    expect(missing.map((c) => c.id)).toEqual(['secure-context']);
  });

  it('flags missing getUserMedia', () => {
    const missing = missingRequired(detectCapabilities(env({ navigator: {} })));
    expect(missing.map((c) => c.id)).toEqual(['camera']);
  });

  it('treats a throwing or null WebGL2 context as unavailable', () => {
    const nullCtx = env({ createCanvas: () => ({ getContext: () => null }) });
    const throwing = env({
      createCanvas: () => ({
        getContext: () => {
          throw new Error('no GPU');
        },
      }),
    });
    for (const e of [nullCtx, throwing]) {
      expect(missingRequired(detectCapabilities(e)).map((c) => c.id)).toEqual(['webgl2']);
    }
  });

  it('does not treat optional features as required', () => {
    const caps = detectCapabilities(env({ hasFullscreen: false, hasScreenDetails: false }));
    expect(missingRequired(caps)).toEqual([]);
    expect(caps.find((c) => c.id === 'fullscreen')?.available).toBe(false);
  });
});
