/** Position and size of a window, in screen coordinates (CSS pixels). */
export interface WindowBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** window.open features for a popup at `bounds` (or a default size). */
export function popupFeatures(bounds?: WindowBounds): string {
  if (!bounds) return 'popup,width=1280,height=720';
  const r = (v: number) => Math.round(v);
  // `fullscreen` asks Chromium to open the popup full screen when the page has
  // the window-management permission; other browsers ignore it.
  return `popup,left=${r(bounds.left)},top=${r(bounds.top)},width=${r(bounds.width)},height=${r(bounds.height)},fullscreen`;
}

const STYLE = `
  html, body { margin: 0; height: 100%; background: #000; overflow: hidden; }
  video { width: 100%; height: 100%; object-fit: contain; display: block; }
  body.idle { cursor: none; }
  .hint {
    position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%);
    padding: 8px 14px; border-radius: 6px; background: rgba(0,0,0,.7); color: #fff;
    font: 14px system-ui, sans-serif; pointer-events: none; transition: opacity .5s;
  }
  body.idle .hint, :fullscreen .hint { opacity: 0; }
`;

/**
 * A second window, meant for the projector, showing the output canvas live
 * (through `captureStream`) while the camera view and controls stay in the
 * main window. Double-click toggles full screen in that window.
 */
export class ProjectorWindow {
  private win: Window | null = null;
  private stream: MediaStream | null = null;
  private idleTimer = 0;

  constructor(
    private readonly source: HTMLCanvasElement,
    private readonly onChange: (open: boolean) => void,
  ) {
    window.addEventListener('pagehide', () => this.close());
  }

  get isOpen(): boolean {
    return this.win !== null && !this.win.closed;
  }

  /** The window's size in device pixels, to render the output at. */
  get pixelSize(): { width: number; height: number } | null {
    const w = this.win;
    if (!w || w.closed) return null;
    const dpr = w.devicePixelRatio || 1;
    return {
      width: Math.max(1, Math.round(w.innerWidth * dpr)),
      height: Math.max(1, Math.round(w.innerHeight * dpr)),
    };
  }

  static get supported(): boolean {
    return typeof HTMLCanvasElement.prototype.captureStream === 'function';
  }

  /** Open the window (call from a click). Returns false if a popup blocker stopped it. */
  open(bounds?: WindowBounds): boolean {
    if (this.isOpen) {
      this.win!.focus();
      return true;
    }
    const win = window.open('', 'cameracable-projector', popupFeatures(bounds));
    if (!win) return false;
    this.win = win;
    const doc = win.document;
    doc.title = 'CameraCable output';
    const style = doc.createElement('style');
    style.textContent = STYLE;
    const video = doc.createElement('video');
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    this.stream = this.source.captureStream();
    video.srcObject = this.stream;
    const hint = doc.createElement('div');
    hint.className = 'hint';
    hint.textContent = 'Double-click for full screen';
    doc.head.replaceChildren(style);
    doc.body.replaceChildren(video, hint);
    void video.play().catch(() => undefined);

    const wake = () => {
      doc.body.classList.remove('idle');
      win.clearTimeout(this.idleTimer);
      this.idleTimer = win.setTimeout(() => doc.body.classList.add('idle'), 2000);
    };
    doc.addEventListener('pointermove', wake);
    wake();
    doc.addEventListener('dblclick', () => {
      if (doc.fullscreenElement) void doc.exitFullscreen();
      else void doc.documentElement.requestFullscreen().catch(() => undefined);
    });
    win.addEventListener('pagehide', () => this.closed());
    this.onChange(true);
    return true;
  }

  close(): void {
    if (this.win && !this.win.closed) this.win.close();
    this.closed();
  }

  private closed(): void {
    if (!this.win) return;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    this.win = null;
    this.onChange(false);
  }
}
