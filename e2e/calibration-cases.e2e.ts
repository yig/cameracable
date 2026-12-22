import { describe, expect, it } from 'vitest';
import { calibrate, openApp, text, useBrowser, waitForText } from './app';

useBrowser();

describe('calibration cases', () => {
  it('measures an upright screen', async () => {
    const page = await openApp();
    expect(await calibrate(page, { shape: 'upright' })).toMatch(/camera blur \([\d.]+ px\)/);
  });

  it('measures the blur when readings arrive after the pattern has changed', async () => {
    const page = await openApp();
    await page.evaluate(() => window.cam.delaySquares());
    expect(await calibrate(page, {})).toMatch(/camera blur \([\d.]+ px\)/);
  });

  it('is cancelled by Pause, with a message', async () => {
    const page = await openApp();
    await page.evaluate(() => window.cam.play());
    await page.click('#start');
    await waitForText(page, 'info', /rendering/);
    await page.click('#calibrate');
    await page.click('#pause');
    expect(await text(page, 'message')).toMatch(/Calibration cancelled/);
    expect(await text(page, 'calibrate')).toBe('Calibrate');
  });
});
