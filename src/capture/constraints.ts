/**
 * Pure helpers for camera constraints, errors and track controls.
 * Kept free of browser globals so they can be unit-tested.
 */

/** Widest picture to ask 60 frames a second of. */
const FAST_WIDTH = 1920;

/**
 * Ask for a 16:9 picture near `width` pixels wide (4K by default), rear camera
 * first; up to 1080p at `fps` frames a second, above at 30. Browsers weigh size against
 * speed: asked for 4K at 60, a camera with 1080p30 and 720p60 would give 720p
 * (see `fasterConstraints` for those).
 */
export function buildConstraints(
  deviceId?: string,
  width = 3840,
  fps = 60,
): MediaStreamConstraints {
  const video: MediaTrackConstraints = {
    width: { ideal: width },
    height: { ideal: Math.round((width * 9) / 16) },
    frameRate: { ideal: width <= FAST_WIDTH ? fps : 30 },
  };
  if (deviceId) {
    video.deviceId = { exact: deviceId };
  } else {
    video.facingMode = { ideal: 'environment' };
  }
  return { video, audio: false };
}

/**
 * A camera asked for 4K that gave 1080p or less: constraints for the same
 * size at 60 frames a second, or null if it is larger or no faster.
 */
export function fasterConstraints(
  settings: { width?: number; height?: number; frameRate?: number },
  maxFrameRate: number | undefined,
): MediaTrackConstraints | null {
  const { width = 0, height = 0, frameRate = 0 } = settings;
  // (Phones held upright may report the sides swapped.)
  const long = Math.max(width, height);
  if (long === 0 || long > FAST_WIDTH) return null;
  if (frameRate > 31 || (maxFrameRate ?? 0) <= 31) return null;
  return {
    width: { ideal: long },
    height: { ideal: Math.min(width, height) },
    frameRate: { ideal: 60 },
  };
}

/** Turn a getUserMedia failure into a message a presenter can act on. */
export function describeCameraError(err: unknown): string {
  switch (errorName(err)) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Camera permission was denied. Allow camera access in the browser’s site settings, then try again.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No camera was found on this device.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'The camera is in use by another app or tab, or could not be started. Close other apps using it and try again.';
    case 'OverconstrainedError':
      return 'The selected camera is no longer available. Pick another camera.';
    case 'SecurityError':
      return 'Camera access is blocked on this page. It must be served over HTTPS.';
    case 'AbortError':
      return 'Starting the camera was interrupted. Try again.';
    default:
      return `Could not start the camera${err instanceof Error && err.message ? `: ${err.message}` : '.'}`;
  }
}

/** Error name, matched by shape: DOMException is not an Error subclass everywhere. */
export function errorName(err: unknown): string {
  const name = typeof err === 'object' && err !== null ? (err as { name?: unknown }).name : '';
  return typeof name === 'string' ? name : '';
}

/**
 * Image-capture constraints that browsers expose on some cameras but that
 * TypeScript's DOM types do not yet include.
 */
export type AutoMode = 'none' | 'manual' | 'single-shot' | 'continuous';

export interface ExtendedCapabilities {
  focusMode?: AutoMode[];
  exposureMode?: AutoMode[];
  whiteBalanceMode?: AutoMode[];
  exposureCompensation?: { min: number; max: number; step: number };
  frameRate?: { max?: number };
}

export type ModeKey = 'focusMode' | 'exposureMode' | 'whiteBalanceMode';
export const MODE_KEYS: readonly ModeKey[] = ['focusMode', 'exposureMode', 'whiteBalanceMode'];

/**
 * Constraints that freeze (lock) or release the camera's automatic focus,
 * exposure and white balance. Locking keeps the current values: once the
 * screen is in view, auto-exposure would otherwise keep fighting its
 * brightness. Only modes the camera reports are included.
 */
export function autoModeConstraints(
  caps: ExtendedCapabilities,
  lock: boolean,
): Record<string, AutoMode> {
  const out: Record<string, AutoMode> = {};
  for (const key of MODE_KEYS) {
    const modes = caps[key];
    if (!modes || modes.length === 0) continue;
    const wanted: AutoMode[] = lock ? ['manual', 'single-shot'] : ['continuous'];
    const mode = wanted.find((m) => modes.includes(m));
    if (mode) out[key] = mode;
  }
  return out;
}

/**
 * Whether exposure and white balance are really held, from the track's
 * settings after locking. `advanced` constraints are best effort: applying
 * them can succeed without changing anything, and many cameras (iPhones
 * among them) lack some of the modes. A white balance the camera does not
 * report at all is given the benefit of the doubt; exposure is not.
 */
export function exposureHeld(settings: Partial<Record<ModeKey, string>>): boolean {
  const held = (m: string | undefined) => m === 'manual' || m === 'single-shot' || m === 'none';
  return (
    held(settings.exposureMode) &&
    (settings.whiteBalanceMode === undefined || held(settings.whiteBalanceMode))
  );
}

export function canLockAuto(caps: ExtendedCapabilities): boolean {
  return Object.keys(autoModeConstraints(caps, true)).length > 0;
}
