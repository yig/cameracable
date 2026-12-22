import { describe, expect, it } from 'vitest';
import {
  autoModeConstraints,
  buildConstraints,
  canLockAuto,
  describeCameraError,
  exposureHeld,
  fasterConstraints,
} from './constraints';

describe('buildConstraints', () => {
  it('prefers the rear camera when no device is chosen', () => {
    const video = buildConstraints().video as MediaTrackConstraints;
    expect(video.facingMode).toEqual({ ideal: 'environment' });
    expect(video.deviceId).toBeUndefined();
    expect(video.width).toEqual({ ideal: 3840 });
  });

  it('asks for a smaller picture when told to', () => {
    const video = buildConstraints(undefined, 1920).video as MediaTrackConstraints;
    expect(video.width).toEqual({ ideal: 1920 });
    expect(video.height).toEqual({ ideal: 1080 });
  });

  it('asks for 60 frames a second up to 1080p', () => {
    const rate = (w?: number, fps?: number) =>
      (buildConstraints(undefined, w, fps).video as MediaTrackConstraints).frameRate;
    expect(rate(1280)).toEqual({ ideal: 60 });
    expect(rate(1920)).toEqual({ ideal: 60 });
    expect(rate()).toEqual({ ideal: 30 });
    expect(rate(1920, 30)).toEqual({ ideal: 30 });
  });

  it('uses the exact device when one is chosen', () => {
    const video = buildConstraints('abc').video as MediaTrackConstraints;
    expect(video.deviceId).toEqual({ exact: 'abc' });
    expect(video.facingMode).toBeUndefined();
  });
});

describe('fasterConstraints', () => {
  const hd = { width: 1920, height: 1080, frameRate: 30 };

  it('asks for the same size at 60 frames a second', () => {
    const wanted = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } };
    expect(fasterConstraints(hd, 60)).toEqual(wanted);
    expect(fasterConstraints({ ...hd, width: 1080, height: 1920 }, 60)).toEqual(wanted);
  });

  it('leaves larger pictures and cameras that are no faster alone', () => {
    expect(fasterConstraints({ width: 3840, height: 2160, frameRate: 30 }, 60)).toBeNull();
    expect(fasterConstraints(hd, 30)).toBeNull();
    expect(fasterConstraints(hd, undefined)).toBeNull();
    expect(fasterConstraints({ ...hd, frameRate: 60 }, 60)).toBeNull();
    expect(fasterConstraints({}, 60)).toBeNull();
  });
});

describe('exposureHeld', () => {
  it('needs exposure itself to be held, not just focus or white balance', () => {
    expect(exposureHeld({ whiteBalanceMode: 'manual' })).toBe(false);
    expect(exposureHeld({ exposureMode: 'continuous', whiteBalanceMode: 'manual' })).toBe(false);
    expect(exposureHeld({ exposureMode: 'manual', whiteBalanceMode: 'continuous' })).toBe(false);
    expect(exposureHeld({ exposureMode: 'manual' })).toBe(true);
    expect(exposureHeld({ exposureMode: 'single-shot', whiteBalanceMode: 'manual' })).toBe(true);
  });
});

describe('describeCameraError', () => {
  it('explains permission denial', () => {
    const err = Object.assign(new Error('x'), { name: 'NotAllowedError' });
    expect(describeCameraError(err)).toMatch(/permission/i);
  });

  it('matches DOMException-like objects by name', () => {
    expect(describeCameraError({ name: 'NotReadableError' })).toMatch(/in use/);
  });

  it('falls back to the error message', () => {
    expect(describeCameraError(new Error('boom'))).toBe('Could not start the camera: boom');
    expect(describeCameraError('???')).toBe('Could not start the camera.');
  });
});

describe('autoModeConstraints', () => {
  const caps = {
    focusMode: ['continuous', 'single-shot', 'manual'] as const,
    exposureMode: ['continuous', 'manual'] as const,
    whiteBalanceMode: ['continuous', 'single-shot'] as const,
  };

  it('locks with manual where possible, single-shot otherwise', () => {
    expect(autoModeConstraints({ ...caps } as never, true)).toEqual({
      focusMode: 'manual',
      exposureMode: 'manual',
      whiteBalanceMode: 'single-shot',
    });
  });

  it('unlocks to continuous', () => {
    expect(autoModeConstraints({ ...caps } as never, false)).toEqual({
      focusMode: 'continuous',
      exposureMode: 'continuous',
      whiteBalanceMode: 'continuous',
    });
  });

  it('reports no lock support when the camera exposes no modes', () => {
    expect(canLockAuto({})).toBe(false);
    expect(canLockAuto({ exposureMode: ['continuous'] })).toBe(false);
  });
});
