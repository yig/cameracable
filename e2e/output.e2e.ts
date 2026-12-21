import { describe, expect, it } from 'vitest';
import {
  CORNERS,
  fill,
  loseContext,
  openAdjust,
  openApp,
  outputAt,
  text,
  useBrowser,
  waitForText,
} from './app';

useBrowser();

const middle: [number, number][] = [[0.5, 0.5]];

describe('live output', () => {
  it('finds the screen and shows it', async () => {
    const page = await openApp();
    await page.click('#start');
    await waitForText(page, 'detect-status', /screen locked, edges fitted/);
    await waitForText(page, 'info', /960×540.*rendering \d+ fps/);
    await fill(page, '#ff0000');
    await expect.poll(async () => (await outputAt(page, middle))[0]![1]).toBeLessThan(90);
  });

  it('freezes on Pause, and keeps the frozen image when the graphics are lost', async () => {
    const page = await openApp({}, CORNERS);
    await openAdjust(page);
    await page.click('#enhance'); // plain colours are easier to compare
    await page.click('#start');
    await fill(page, '#ff0000');
    const red = async () => {
      const [r, g] = (await outputAt(page, middle))[0]!;
      return r - g > 60;
    };
    await expect.poll(red).toBe(true);
    await page.click('#pause');
    await fill(page, '#ffffff');
    await page.waitForTimeout(600);
    expect(await red()).toBe(true);
    await loseContext(page);
    expect(await red()).toBe(true);
    expect(await text(page, 'info')).toMatch(/paused/);
    await page.click('#pause');
    await expect.poll(red).toBe(false);
  });

  it('keeps shortcuts working after a checkbox was clicked', async () => {
    const page = await openApp({}, CORNERS);
    await page.click('#start');
    await waitForText(page, 'info', /rendering/);
    await openAdjust(page);
    await page.click('#denoise');
    await page.keyboard.press('Space'); // presses the checkbox
    expect(await page.isChecked('#denoise')).toBe(true);
    expect(await text(page, 'pause')).toBe('Pause');
    await page.keyboard.press('p');
    expect(await text(page, 'pause')).toBe('Resume');
  });

  it('keeps one camera stream when started twice', async () => {
    const page = await openApp({}, CORNERS);
    await page.evaluate(() => {
      document.getElementById('start')!.click();
      document.getElementById('restart')!.click(); // a second start while the first waits
    });
    await waitForText(page, 'info', /rendering/);
    const live = await page.evaluate(
      () => window.cam.streams.filter((s) => s.getTracks()[0]!.readyState === 'live').length,
    );
    expect(live).toBe(1);
  });

  it('says so when the camera stops by itself', async () => {
    const page = await openApp({}, CORNERS);
    await page.click('#start');
    await waitForText(page, 'info', /rendering/);
    await page.evaluate(() => {
      const track = window.cam.streams.at(-1)!.getTracks()[0]!;
      track.dispatchEvent(new Event('ended'));
    });
    expect(await text(page, 'message')).toMatch(/camera stopped/);
  });
});

describe('settings', () => {
  const phone = { hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } };

  it('start light on phones, are remembered, and get lighter after a crash', async () => {
    const page = await openApp(phone);
    expect(await page.isChecked('#enhance')).toBe(false);
    expect(await page.inputValue('#resolution')).toBe('1920');
    await openAdjust(page);
    await page.click('#sharpen');
    await page.reload();
    expect(await page.isChecked('#enhance')).toBe(true);
    expect(await page.isChecked('#sharpen')).toBe(true);
    expect(await text(page, 'message')).toBe('');
    // A page killed while running leaves its mark behind.
    // (Set as the next page opens: reloading it here is a proper goodbye.)
    await page.addInitScript(() => localStorage.setItem('cameracable.running', String(Date.now())));
    await page.reload();
    expect(await text(page, 'message')).toMatch(/ran out of memory/);
    expect(await page.isChecked('#enhance')).toBe(false);
  });
});

describe('without the full screen API working', () => {
  it('fills the window when full screen is refused', async () => {
    const page = await openApp({}, CORNERS);
    await page.evaluate(() => {
      Element.prototype.requestFullscreen = () => Promise.reject(new TypeError('refused'));
    });
    await page.click('#start');
    await waitForText(page, 'info', /rendering/);
    await page.click('#present');
    await expect
      .poll(() => page.locator('#output-frame').boundingBox())
      .toMatchObject({ x: 0, y: 0, width: 1100, height: 800 });
    await page.keyboard.press('Escape');
    expect(await text(page, 'present')).toBe('Present');
  });
});
