import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import {
  fill,
  loseContext,
  calibrate,
  openApp,
  outputAt,
  text,
  useBrowser,
  waitForText,
  type Rgb,
} from './app';

useBrowser();

/** Greys and colours to compare with what the slide really shows. */
const PATCHES: Rgb[] = [
  [255, 255, 255],
  [128, 128, 128],
  [60, 60, 60],
  [200, 60, 60],
];

/** A dark slide with a patch of each colour; returns the largest channel error. */
async function colourError(page: Page): Promise<number> {
  await page.evaluate((patches) => {
    window.cam.slide((ctx, w, h) => {
      ctx.fillStyle = 'rgb(30 30 30)';
      ctx.fillRect(0, 0, w, h);
      patches.forEach((p, i) => {
        ctx.fillStyle = `rgb(${p.join(' ')})`;
        ctx.fillRect((0.05 + 0.24 * i) * w, 0.3 * h, 0.18 * w, 0.4 * h);
      });
    });
  }, PATCHES);
  await page.waitForTimeout(2500); // exposure following settles
  const seen = await outputAt(
    page,
    PATCHES.map((_, i) => [0.14 + 0.24 * i, 0.5]),
  );
  return Math.max(...seen.flatMap((s, i) => s.map((v, c) => Math.abs(v - PATCHES[i]![c]!))));
}

describe('calibration', () => {
  it('measures under auto exposure, and stays right through pause, nudge and exposure changes', async () => {
    const page = await openApp();
    const message = await calibrate(page, { auto: true });
    expect(message).toMatch(/^Calibrated: .*tone curve, colours, camera blur \([\d.]+ px\)/);
    expect(message).toMatch(/followed in the surroundings/);
    expect(await colourError(page)).toBeLessThan(20);
    // Someone turns the lights down: the camera's exposure changes by itself.
    await page.evaluate(() => (window.cam.gain = 0.7));
    expect(await colourError(page)).toBeLessThan(20);
    // An all dark slide must not be taken for a dark camera.
    await fill(page, 'rgb(30 30 30)');
    await page.waitForTimeout(1500);
    expect(await colourError(page)).toBeLessThan(20);
    await page.evaluate(() => (window.cam.gain = 1));

    await loseContext(page);
    await waitForText(page, 'info', /· calibrated/);

    // Pausing nudges a hand-held phone; the calibration must survive.
    await page.click('#pause');
    await page.evaluate(() => (window.cam.shift = 0.02));
    await colourError(page);
    await page.click('#pause');
    await page.waitForTimeout(6000); // locked corners are checked once a second
    expect(await text(page, 'info')).toMatch(/· calibrated/);
    expect(await colourError(page)).toBeLessThan(30);

    // Moved far away it does not apply, until the screen is back.
    await page.evaluate(() => (window.cam.shift = 0.12));
    await fill(page, '#ffffff');
    await waitForText(page, 'info', /calibration off: the screen moved/, 15_000);
    await page.evaluate(() => (window.cam.shift = 0));
    await fill(page, '#ffffff');
    await waitForText(page, 'info', /· calibrated/, 15_000);
  });
});
