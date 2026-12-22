/**
 * The choices remembered between visits, and what to change after a crash.
 * iOS reloads a page that uses too much memory; without this it would come
 * back with the same settings and crash again. Storage may be missing or
 * full (private browsing): then nothing is remembered.
 */
export interface Settings {
  enhance: boolean;
  moire: boolean;
  denoise: boolean;
  sharpen: boolean;
  superRes: boolean;
  keepUp: boolean;
  /** Picture width asked of the camera. */
  resolution: string;
  /** Pictures a second asked of the camera. */
  frameRate: string;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** `localStorage`, or a stand-in that remembers nothing where it is blocked. */
export function browserStore(): Store {
  try {
    return localStorage;
  } catch {
    return { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  }
}

const SETTINGS_KEY = 'cameracable.settings';
const RUNNING_KEY = 'cameracable.running';
export const RESOLUTIONS = ['3840', '1920', '1280'];
const FRAME_RATES = ['60', '30'];

/** Everything on for laptops; a smaller picture and nothing on for phones. */
export function defaultSettings(handheld: boolean): Settings {
  const on = !handheld;
  return {
    enhance: on,
    moire: on,
    denoise: on,
    sharpen: on,
    superRes: on,
    keepUp: true,
    resolution: handheld ? '1920' : '3840',
    frameRate: '60',
  };
}

/** The saved settings over `defaults`; unknown or damaged values are ignored. */
export function loadSettings(store: Store, defaults: Settings): Settings {
  const out: Settings = { ...defaults };
  try {
    const saved = JSON.parse(store.getItem(SETTINGS_KEY) ?? '{}') as Partial<Settings>;
    for (const key of ['enhance', 'moire', 'denoise', 'sharpen', 'superRes', 'keepUp'] as const) {
      if (typeof saved[key] === 'boolean') out[key] = saved[key];
    }
    if (saved.resolution && RESOLUTIONS.includes(saved.resolution)) {
      out.resolution = saved.resolution;
    }
    if (saved.frameRate && FRAME_RATES.includes(saved.frameRate)) {
      out.frameRate = saved.frameRate;
    }
  } catch {
    // Keep the defaults.
  }
  return out;
}

export function saveSettings(store: Store, settings: Settings): void {
  try {
    store.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Not remembered, then.
  }
}

/**
 * One step lighter: first without the memory-hungry steps, then without any,
 * then with a smaller picture. Null if there is nothing left to give up.
 */
export function lighter(s: Settings): Settings | null {
  if (s.enhance && (s.superRes || s.denoise || s.moire)) {
    return { ...s, superRes: false, denoise: false, moire: false };
  }
  if (s.enhance) return { ...s, enhance: false, sharpen: false };
  const next = RESOLUTIONS[RESOLUTIONS.indexOf(s.resolution) + 1];
  return next ? { ...s, resolution: next } : null;
}

/** A page that was running this recently and did not say goodbye crashed, ms. */
const CRASH_WINDOW_MS = 60_000;

/**
 * Notices that the page died while the camera was running: `beat` leaves a
 * mark now and then, `stop` (hidden, closed, camera off) removes it. A fresh
 * mark at startup means the last page never got to `stop`.
 */
export class CrashMark {
  constructor(private readonly store: Store) {}

  beat(now: number): void {
    try {
      this.store.setItem(RUNNING_KEY, String(now));
    } catch {
      // Crashes go unnoticed, then.
    }
  }

  stop(): void {
    try {
      this.store.removeItem(RUNNING_KEY);
    } catch {
      // As above.
    }
  }

  /** Whether the last page crashed; clears the mark. */
  crashed(now: number): boolean {
    let mark: string | null;
    try {
      mark = this.store.getItem(RUNNING_KEY);
    } catch {
      return false;
    }
    this.stop();
    const age = now - Number(mark);
    return mark !== null && age >= 0 && age < CRASH_WINDOW_MS;
  }
}
