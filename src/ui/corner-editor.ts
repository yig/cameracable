import type { Point, Quad } from '../geometry/homography';
import { isConvex, orderCorners } from '../geometry/quad';

const LABELS = ['Top-left', 'Top-right', 'Bottom-right', 'Bottom-left'];
const LOUPE_SIZE = 120;
const LOUPE_ZOOM = 4;

/**
 * Draggable corner handles over the camera view, a magnifier while dragging,
 * arrow-key nudging, and a "tap four corners" mode. Reports every change as
 * a manual edit through `onEdit`.
 */
export class CornerEditor {
  private readonly handles: HTMLButtonElement[];
  private readonly loupe: HTMLCanvasElement;
  private readonly loupeCtx: CanvasRenderingContext2D | null;
  private quad: Quad | null = null;
  private tapPoints: Point[] = [];
  private tapping = false;

  constructor(
    private readonly frame: HTMLElement,
    private readonly video: HTMLVideoElement,
    private readonly onEdit: (quad: Quad) => void,
    private readonly onTapProgress: (tapped: number) => void = () => undefined,
  ) {
    this.handles = LABELS.map((label, i) => this.createHandle(label, i));
    this.loupe = document.createElement('canvas');
    this.loupe.className = 'loupe';
    this.loupe.width = LOUPE_SIZE;
    this.loupe.height = LOUPE_SIZE;
    this.loupe.hidden = true;
    this.loupeCtx = this.loupe.getContext('2d');
    frame.append(...this.handles, this.loupe);
    frame.addEventListener('pointerdown', (e) => this.onFramePointerDown(e));
  }

  /** Show the given corners (from detection or a previous edit). */
  setQuad(quad: Quad): void {
    this.quad = quad;
    quad.forEach((p, i) => this.place(this.handles[i]!, p));
  }

  /** Start "tap four corners": the next four taps on the frame set the corners. */
  startTapping(): void {
    this.tapping = true;
    this.tapPoints = [];
    this.frame.classList.add('tapping');
    this.onTapProgress(0);
  }

  cancelTapping(): void {
    this.tapping = false;
    this.frame.classList.remove('tapping');
  }

  get isTapping(): boolean {
    return this.tapping;
  }

  private createHandle(label: string, index: number): HTMLButtonElement {
    const h = document.createElement('button');
    h.type = 'button';
    h.className = 'corner-handle';
    h.setAttribute('aria-label', `${label} corner. Drag, or use arrow keys to adjust.`);
    h.addEventListener('pointerdown', (e) => this.startDrag(e, index));
    h.addEventListener('keydown', (e) => this.onKey(e, index));
    return h;
  }

  private place(el: HTMLElement, [x, y]: Point): void {
    el.style.left = `${x * 100}%`;
    el.style.top = `${y * 100}%`;
  }

  private toNormalized(e: PointerEvent): Point {
    const r = this.frame.getBoundingClientRect();
    return [
      Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    ];
  }

  private startDrag(e: PointerEvent, index: number): void {
    if (this.tapping || !this.quad) return;
    e.preventDefault();
    e.stopPropagation();
    const handle = this.handles[index]!;
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('dragging');
    const move = (ev: PointerEvent) => {
      const p = this.toNormalized(ev);
      this.moveCorner(index, p);
      this.showLoupe(p);
    };
    const end = () => {
      handle.classList.remove('dragging');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      this.loupe.hidden = true;
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    this.showLoupe(this.quad[index]!);
  }

  private onKey(e: KeyboardEvent, index: number): void {
    if (!this.quad) return;
    const step = (e.shiftKey ? 10 : 1) / Math.max(1, this.video.videoWidth || 1000);
    const stepY = (e.shiftKey ? 10 : 1) / Math.max(1, this.video.videoHeight || 1000);
    const [x, y] = this.quad[index]!;
    const moves: Record<string, Point> = {
      ArrowLeft: [x - step, y],
      ArrowRight: [x + step, y],
      ArrowUp: [x, y - stepY],
      ArrowDown: [x, y + stepY],
    };
    const p = moves[e.key];
    if (!p) return;
    e.preventDefault();
    this.moveCorner(index, [Math.min(1, Math.max(0, p[0])), Math.min(1, Math.max(0, p[1]))]);
  }

  /** Move one corner, ignoring moves that would fold the quad. */
  private moveCorner(index: number, p: Point): void {
    if (!this.quad) return;
    const next = this.quad.map((c, i) => (i === index ? p : c)) as unknown as Quad;
    if (!isConvex(next)) return;
    this.setQuad(next);
    this.onEdit(next);
  }

  private onFramePointerDown(e: PointerEvent): void {
    if (!this.tapping) return;
    e.preventDefault();
    const p = this.toNormalized(e);
    this.tapPoints.push(p);
    this.onTapProgress(this.tapPoints.length);
    if (this.tapPoints.length < 4) return;
    this.cancelTapping();
    const quad = orderCorners(this.tapPoints);
    if (isConvex(quad)) {
      this.setQuad(quad);
      this.onEdit(quad);
    }
  }

  /** Magnified view of the camera around `p`, drawn above the finger. */
  private showLoupe(p: Point): void {
    const ctx = this.loupeCtx;
    const v = this.video;
    if (!ctx || v.videoWidth === 0) return;
    const r = this.frame.getBoundingClientRect();
    const srcSize = (LOUPE_SIZE / LOUPE_ZOOM) * (v.videoWidth / r.width);
    const sx = p[0] * v.videoWidth - srcSize / 2;
    const sy = p[1] * v.videoHeight - srcSize / 2;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, LOUPE_SIZE, LOUPE_SIZE);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(v, sx, sy, srcSize, srcSize, 0, 0, LOUPE_SIZE, LOUPE_SIZE);
    ctx.strokeStyle = 'rgb(80 160 255)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(LOUPE_SIZE / 2, 0);
    ctx.lineTo(LOUPE_SIZE / 2, LOUPE_SIZE);
    ctx.moveTo(0, LOUPE_SIZE / 2);
    ctx.lineTo(LOUPE_SIZE, LOUPE_SIZE / 2);
    ctx.stroke();

    // Keep the loupe inside the frame, above the pointer where possible.
    const px = p[0] * r.width;
    const py = p[1] * r.height;
    const left = Math.min(r.width - LOUPE_SIZE, Math.max(0, px - LOUPE_SIZE / 2));
    const top =
      py - LOUPE_SIZE - 40 >= 0 ? py - LOUPE_SIZE - 40 : Math.min(r.height - LOUPE_SIZE, py + 40);
    this.loupe.style.left = `${left}px`;
    this.loupe.style.top = `${top}px`;
    this.loupe.hidden = false;
  }
}
