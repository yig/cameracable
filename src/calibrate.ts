/**
 * The calibration page, shown on the shared screen: plays the calibration
 * patterns (src/calibration/patterns.ts) in a loop, full screen, for the
 * projector device to find the screen and measure the camera.
 */
import './theme.css';
import { byId } from './app/dom';
import { HOLD_S, phases } from './calibration/patterns';
import { KeepAwake } from './platform/wake-lock';

const intro = byId('intro');
const canvas = byId<HTMLCanvasElement>('pattern');
const notice = byId('fullscreen-notice');
const keepAwake = new KeepAwake();
let timer = 0;
let phase = 0;

/** Full screen, or installed and opened from the Home Screen (no browser bars). */
function coversScreen(): boolean {
  return (
    document.fullscreenElement !== null ||
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches
  );
}

function draw(): void {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(window.innerWidth * dpr);
  const h = Math.round(window.innerHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d')!;
  const p = phases(w / h)[phase]!;
  const css = (rgb: number[]) => `rgb(${rgb.map((v) => Math.round(v * 255)).join(' ')})`;
  ctx.fillStyle = css(p.background);
  ctx.fillRect(0, 0, w, h);
  for (const r of p.rects) {
    ctx.save();
    ctx.translate(((r.x0 + r.x1) / 2) * w, ((r.y0 + r.y1) / 2) * h);
    ctx.rotate(r.angle ?? 0);
    ctx.fillStyle = css(r.rgb);
    const rw = (r.x1 - r.x0) * w;
    const rh = (r.y1 - r.y0) * h;
    ctx.fillRect(-rw / 2, -rh / 2, rw, rh);
    ctx.restore();
  }
}

async function start(force = false): Promise<void> {
  if (!coversScreen()) {
    await document.documentElement.requestFullscreen?.().catch(() => undefined);
  }
  if (!coversScreen() && !force) {
    // The patterns must cover the whole screen: say so instead of carrying on.
    notice.hidden = false;
    return;
  }
  if (!canvas.hidden) return; // already playing (Start pressed twice)
  notice.hidden = true;
  intro.hidden = true;
  canvas.hidden = false;
  phase = 0;
  draw();
  void keepAwake.enable();
  timer = window.setInterval(() => {
    phase = (phase + 1) % phases(1).length;
    draw();
  }, HOLD_S * 1000);
}

function stop(): void {
  window.clearInterval(timer);
  canvas.hidden = true;
  intro.hidden = false;
  void keepAwake.disable();
  if (document.fullscreenElement) void document.exitFullscreen();
}

byId('start').addEventListener('click', () => void start());
byId('start-anyway').addEventListener('click', () => void start(true));
canvas.addEventListener('pointerdown', stop);
window.addEventListener('resize', () => {
  if (!canvas.hidden) draw();
});
document.addEventListener('keydown', () => {
  if (!canvas.hidden) stop();
});
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && !canvas.hidden && !coversScreen()) stop();
});
