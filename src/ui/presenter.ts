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
 */
export class Presenter {
  private details: ScreenDetails | null = null;
  private idleTimer = 0;

  constructor(
    private readonly element: HTMLElement,
    onChange: (presenting: boolean) => void,
  ) {
    document.addEventListener('fullscreenchange', () => {
      const on = this.isPresenting;
      element.classList.toggle('presenting', on);
      if (on) this.wakeCursor();
      else window.clearTimeout(this.idleTimer);
      onChange(on);
    });
    element.addEventListener('pointermove', () => this.wakeCursor());
    element.addEventListener('dblclick', () => void this.exit());
  }

  get isPresenting(): boolean {
    return document.fullscreenElement === this.element;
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

  /** Go full screen, on display `screenIndex` if given and supported. */
  async present(screenIndex?: number): Promise<void> {
    const screen = screenIndex !== undefined ? this.details?.screens[screenIndex] : undefined;
    const options = screen ? ({ screen } as FullscreenOptions) : undefined;
    await this.element.requestFullscreen(options);
  }

  /** Usable area of display `screenIndex` (from `displays()`), if known. */
  screenBounds(screenIndex: number): WindowBounds | undefined {
    const s = this.details?.screens[screenIndex];
    if (!s) return undefined;
    return { left: s.availLeft, top: s.availTop, width: s.availWidth, height: s.availHeight };
  }

  async exit(): Promise<void> {
    if (this.isPresenting) await document.exitFullscreen();
  }

  private wakeCursor(): void {
    this.element.classList.remove('idle');
    window.clearTimeout(this.idleTimer);
    if (!this.isPresenting) return;
    this.idleTimer = window.setTimeout(() => this.element.classList.add('idle'), 2000);
  }
}
