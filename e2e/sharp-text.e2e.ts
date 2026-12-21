import type { Page } from 'playwright';
import { describe, it } from 'vitest';
import { CORNERS, openAdjust, openApp, useBrowser, waitForText } from './app';

useBrowser();

describe('sharp text', () => {
  const lines = [
    'Quarterly results',
    'Revenue grew nine percent',
    'Costs stayed level',
    'Next steps',
  ];
  const slide = (page: Page, lines: string[]) =>
    page.evaluate((lines) => {
      window.cam.slide((ctx, w, h) => {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#111';
        ctx.font = '64px sans-serif';
        lines.forEach((l, i) => ctx.fillText(l, 100, 150 + 140 * i));
      });
    }, lines);

  it('redraws the text, and redoes it when one line changes', async () => {
    const page = await openApp({}, CORNERS);
    await slide(page, lines);
    await page.click('#start');
    await waitForText(page, 'info', /rendering/);
    await openAdjust(page);
    await page.click('#sharp-text');
    await waitForText(page, 'message', /Sharp text: [34] lines redrawn/, 60_000);
    await slide(page, [...lines.slice(0, 2), 'Hiring is paused', lines[3]!]);
    await waitForText(page, 'message', /Screen changed|Finding text/);
    await waitForText(page, 'message', /Sharp text: [34] lines redrawn/, 60_000);
  });
});
