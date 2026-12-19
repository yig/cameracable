/**
 * The calibration page, shown on the shared screen: alternates the whole
 * screen between white and dark grey so the projector device can find it
 * unambiguously (see src/detect/calibration.ts).
 */
import { byId } from './app/dom';
import { CALIBRATION_PERIOD_S } from './detect/constants';
import { KeepAwake } from './platform/wake-lock';

const intro = byId('intro');
const pattern = byId('pattern');
const keepAwake = new KeepAwake();
let timer = 0;

function start(): void {
  intro.hidden = true;
  pattern.hidden = false;
  pattern.classList.remove('grey');
  void document.documentElement.requestFullscreen?.().catch(() => undefined);
  void keepAwake.enable();
  timer = window.setInterval(
    () => pattern.classList.toggle('grey'),
    (CALIBRATION_PERIOD_S / 2) * 1000,
  );
}

function stop(): void {
  window.clearInterval(timer);
  pattern.hidden = true;
  intro.hidden = false;
  void keepAwake.disable();
  if (document.fullscreenElement) void document.exitFullscreen();
}

byId('start').addEventListener('click', start);
pattern.addEventListener('pointerdown', stop);
document.addEventListener('keydown', () => {
  if (!pattern.hidden) stop();
});
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && !pattern.hidden) stop();
});
