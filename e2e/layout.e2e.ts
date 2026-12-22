import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { openAdjust, openApp, text, useBrowser, waitForText } from './app';

useBrowser();

const phone = { hasTouch: true, isMobile: true };
const screens = {
  'an upright phone': { ...phone, viewport: { width: 390, height: 664 } },
  'a small upright phone': { ...phone, viewport: { width: 320, height: 548 } },
  'a phone on its side': { ...phone, viewport: { width: 750, height: 342 } },
  'a small phone on its side': { ...phone, viewport: { width: 568, height: 320 } },
  'a laptop': { viewport: { width: 1280, height: 720 } },
};

/** Elements of the default view that are not completely inside the window, or cut off. */
const outside = (page: Page) =>
  page.evaluate(() => {
    const bad: string[] = [];
    const root = document.documentElement;
    if (root.scrollHeight > innerHeight) bad.push(`page ${root.scrollHeight} high`);
    if (root.scrollWidth > innerWidth) bad.push(`page ${root.scrollWidth} wide`);
    const bar = document.getElementById('bar')!;
    if (bar.scrollWidth > bar.clientWidth) bad.push('controls too wide');
    for (const hint of document.querySelectorAll('.frame-hint')) {
      if (hint.scrollHeight > hint.clientHeight) bad.push(`${hint.id} cut off`);
    }
    for (const el of document.querySelectorAll('.frame, figcaption, .tool, .tool .label')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0) continue; // not shown
      if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) {
        bad.push(`${el.id || el.className} ${el.textContent.trim()}`);
      }
    }
    return bad;
  });

describe('layout', () => {
  it.each(Object.entries(screens))('shows both views without scrolling on %s', async (_, size) => {
    const page = await openApp(size);
    await page.evaluate(() => document.fonts.ready);
    // The arrow to choose a camera appears once the list is known.
    await page.locator('#camera-more .icon').last().waitFor();
    expect(await outside(page)).toEqual([]);
    await page.click('#start');
    await waitForText(page, 'detect-status', /screen locked/);
    expect(await outside(page)).toEqual([]);
    const views = await page
      .locator('.frame')
      .evaluateAll((f) => f.map((e) => e.getBoundingClientRect().width));
    for (const w of views) expect(w).toBeGreaterThan(150);
    // The settings make room for themselves; the views stay in sight.
    await openAdjust(page);
    expect(await outside(page)).toEqual([]);
    await page.click('#sharpen');
    expect(await page.isChecked('#enhance')).toBe(true);
  });
});

describe('controls', () => {
  it('offers the calibration page as a link to copy', async () => {
    const page = await openApp({ permissions: ['clipboard-read', 'clipboard-write'] });
    await page.click('#start');
    await waitForText(page, 'info', /rendering/);
    await page.click('#calibrate');
    const url = new URL('calibrate.html', page.url()).href;
    expect(await text(page, 'calibrate-link')).toBe(url);
    expect(await page.getAttribute('#calibrate-link', 'href')).toBe(url);
    await page.click('#copy-link');
    await waitForText(page, 'copy-link', /Copied/);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
    await page.click('#calibrate');
    expect(await page.isVisible('#calibrate-card')).toBe(false);
  });

  it('starts the camera picked from the menu', async () => {
    const page = await openApp();
    await page.click('#camera-more');
    await page.click('text=Phone camera');
    await waitForText(page, 'info', /rendering/);
    expect(await page.isVisible('#camera-pop')).toBe(false);
    expect(await page.evaluate(() => JSON.stringify(window.cam.requests))).toContain('cam1');
    expect(await page.isVisible('#start')).toBe(false);
  });

  it('asks the camera for 30 fps when chosen, and remembers it', async () => {
    const page = await openApp();
    await page.click('#start');
    await waitForText(page, 'info', /rendering/);
    await openAdjust(page);
    await page.selectOption('#resolution', '1920');
    const asked = () => page.evaluate(() => JSON.stringify(window.cam.requests.at(-1)));
    await expect.poll(asked).toContain('"frameRate":{"ideal":60}');
    await page.selectOption('#frame-rate', '30');
    await expect.poll(asked).toContain('"frameRate":{"ideal":30}');
    await page.reload();
    expect(await page.inputValue('#frame-rate')).toBe('30');
  });

  it('makes room for tapping corners, and Dismiss cancels it', async () => {
    const page = await openApp();
    await page.click('#start');
    await waitForText(page, 'info', /rendering/);
    await openAdjust(page);
    await page.click('#tap-corners');
    expect(await page.isVisible('#adjust')).toBe(false);
    expect(await text(page, 'message')).toMatch(/0 of 4/);
    await page.click('#dismiss');
    expect(await text(page, 'message')).toBe('');
    expect(await page.locator('#camera-frame.tapping').count()).toBe(0);
  });
});
