import type { WindowBounds } from './projector-window';

/** Minimal types for the Window Management API (Chromium desktop). */
interface ScreenDetailed extends Screen {
  readonly label: string;
  readonly isPrimary: boolean;
  readonly isInternal: boolean;
  readonly left: number;
  readonly top: number;
  readonly availLeft: number;
  readonly availTop: number;
}
interface ScreenDetails extends EventTarget {
  readonly screens: readonly ScreenDetailed[];
  readonly currentScreen: ScreenDetailed;
}
type WindowWithScreens = Window & { getScreenDetails?(): Promise<ScreenDetails> };
/** Safari before 16.4 and iPad Safari name the Fullscreen API with a prefix. */
type WebkitElement = HTMLElement & { webkitRequestFullscreen?(): Promise<void> | void };
type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?(): Promise<void> | void;
};

/** How the output is being shown full screen. */
export type PresentMode = 'fullscreen' | 'window';

export interface DisplayOption {
  index: number;
  label: string;
  current: boolean;
}

/** Choose the display to present on: an external one when there is one. */
export function pickPresentationScreen(options: DisplayOption[]): number | null {
  if (options.length < 2) return null;
  const other = options.find((o) => !o.current);
  return other ? other.index : null;
}

/**
 * Full-screen presentation of one element, optionally on another display,
 * with the cursor hidden when idle and double-click/tap to exit.
 *
 * Where the page cannot go full screen (iPhone Safari allows it only for
 * videos), the element fills the browser window instead ('window' mode);
 * opened from the Home Screen, that window has no browser bars either.
 */
export class Presenter {
  private details: ScreenDetails | null = null;
  private idleTimer = 0;
  /** Filling the window without the Fullscreen API. */
  private inWindow = false;

  constructor(
    private readonly element: HTMLElement,
    private readonly onChange: (presenting: boolean) => void,
  ) {
    const changed = () => this.changed();
    document.addEventListener('fullscreenchange', changed);
    document.addEventListener('webkitfullscreenchange', changed);
    element.addEventListener('pointermove', () => this.wakeCursor());
    element.addEventListener('dblclick', () => void this.exit());
    // iOS does not reliably turn a double tap into dblclick.
    let lastTap = 0;
    element.addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'touch') return;
      if (e.timeStamp - lastTap < 350) {
        lastTap = 0;
        void this.exit();
      } else {
        lastTap = e.timeStamp;
      }
    });
  }

  get isPresenting(): boolean {
    return this.inWindow || fullscreenElement() === this.element;
  }

  /** Whether this browser lets a page element go full screen. */
  static get canFullscreen(): boolean {
    const el = document.documentElement as WebkitElement;
    return (
      typeof el.requestFullscreen === 'function' || typeof el.webkitRequestFullscreen === 'function'
    );
  }

  /** Opened from the Home Screen or as an installed app: no browser bars. */
  static get standalone(): boolean {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true
    );
  }

  private changed(): void {
    const on = this.isPresenting;
    this.element.classList.toggle('presenting', on);
    document.documentElement.classList.toggle('presenting-in-window', this.inWindow);
    if (on) this.wakeCursor();
    else window.clearTimeout(this.idleTimer);
    this.onChange(on);
  }

  static get canChooseDisplay(): boolean {
    return typeof (window as WindowWithScreens).getScreenDetails === 'function';
  }

  /**
   * List displays. Asks for the window-management permission the first time;
   * returns an empty list if unsupported or denied.
   */
  async displays(): Promise<DisplayOption[]> {
    const w = window as WindowWithScreens;
    if (!w.getScreenDetails) return [];
    try {
      this.details ??= await w.getScreenDetails();
    } catch {
      return [];
    }
    const d = this.details;
    return d.screens.map((s, index) => ({
      index,
      label: `${s.label || `Display ${index + 1}`}${s.isPrimary ? ' (primary)' : ''}`,
      current: s === d.currentScreen,
    }));
  }

  /**
   * Go full screen, on display `screenIndex` if given and supported, or
   * else (no API, or the browser refuses) fill the window. Returns how it
   * is shown.
   */
  async present(screenIndex?: number): Promise<PresentMode> {
    const el = this.element as WebkitElement;
    try {
      if (typeof el.requestFullscreen === 'function') {
        const screen = screenIndex !== undefined ? this.details?.screens[screenIndex] : undefined;
        const options = screen ? ({ screen } as FullscreenOptions) : undefined;
        await el.requestFullscreen(options);
        return 'fullscreen';
      }
      if (typeof el.webkitRequestFullscreen === 'function') {
        await el.webkitRequestFullscreen();
        return 'fullscreen';
      }
    } catch (err) {
      console.warn('Full screen refused, filling the window', err);
    }
    this.inWindow = true;
    this.changed();
    return 'window';
  }

  /** Usable area of display `screenIndex` (from `displays()`), if known. */
  screenBounds(screenIndex: number): WindowBounds | undefined {
    const s = this.details?.screens[screenIndex];
    if (!s) return undefined;
    return { left: s.availLeft, top: s.availTop, width: s.availWidth, height: s.availHeight };
  }

  async exit(): Promise<void> {
    if (this.inWindow) {
      this.inWindow = false;
      this.changed();
      return;
    }
    if (fullscreenElement() !== this.element) return;
    const doc = document as WebkitDocument;
    if (typeof doc.exitFullscreen === 'function') await doc.exitFullscreen();
    else await doc.webkitExitFullscreen?.();
  }

  private wakeCursor(): void {
    this.element.classList.remove('idle');
    window.clearTimeout(this.idleTimer);
    if (!this.isPresenting) return;
    this.idleTimer = window.setTimeout(() => this.element.classList.add('idle'), 2000);
  }
}

function fullscreenElement(): Element | null {
  const doc = document as WebkitDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}
