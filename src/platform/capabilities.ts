/**
 * Browser feature detection.
 *
 * `required` features must all be present for the app to work. `optional`
 * features improve the experience and are used when available.
 */

export interface Capability {
  id: string;
  label: string;
  required: boolean;
  available: boolean;
}

/** The subset of the global environment that detection looks at. */
export interface DetectionEnv {
  isSecureContext: boolean;
  navigator: {
    mediaDevices?: { getUserMedia?: unknown };
    wakeLock?: unknown;
    gpu?: unknown;
  };
  createCanvas: () => { getContext(id: 'webgl2'): unknown };
  hasWorker: boolean;
  hasFullscreen: boolean;
  hasVideoFrameCallback: boolean;
  hasScreenDetails: boolean;
}

export function detectCapabilities(env: DetectionEnv): Capability[] {
  const cap = (id: string, label: string, required: boolean, available: boolean): Capability => ({
    id,
    label,
    required,
    available,
  });

  let webgl2: boolean;
  try {
    webgl2 = env.createCanvas().getContext('webgl2') != null;
  } catch {
    webgl2 = false;
  }

  return [
    cap('secure-context', 'Secure context (HTTPS)', true, env.isSecureContext),
    cap(
      'camera',
      'Camera access',
      true,
      typeof env.navigator.mediaDevices?.getUserMedia === 'function',
    ),
    cap('webgl2', 'WebGL2', true, webgl2),
    cap('worker', 'Web Workers', true, env.hasWorker),
    cap('fullscreen', 'Full screen', false, env.hasFullscreen),
    cap('wake-lock', 'Keep screen awake', false, env.navigator.wakeLock != null),
    cap('video-frame-callback', 'Per-frame video callback', false, env.hasVideoFrameCallback),
    cap('screen-details', 'Choose projector display', false, env.hasScreenDetails),
    cap('webgpu', 'WebGPU (future features)', false, env.navigator.gpu != null),
  ];
}

export function missingRequired(caps: Capability[]): Capability[] {
  return caps.filter((c) => c.required && !c.available);
}

/** Build a DetectionEnv from the real browser globals. */
export function browserEnv(): DetectionEnv {
  return {
    isSecureContext: window.isSecureContext,
    navigator: navigator as DetectionEnv['navigator'],
    createCanvas: () => document.createElement('canvas'),
    hasWorker: typeof Worker === 'function',
    hasFullscreen: typeof document.documentElement.requestFullscreen === 'function',
    hasVideoFrameCallback: 'requestVideoFrameCallback' in HTMLVideoElement.prototype,
    hasScreenDetails: 'getScreenDetails' in window,
  };
}
