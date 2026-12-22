/** Drives the app in Chromium with the synthetic camera of camera.js. */
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { PNG } from 'pngjs';
import { afterAll, afterEach, beforeAll, expect, inject } from 'vitest';

export type Rgb = [number, number, number];

/** `window.cam` in the page (see camera.js). */
export interface Cam {
  shape: 'wide' | 'upright';
  gain: number;
  auto: boolean;
  shift: number;
  streams: MediaStream[];
  requests: MediaStreamConstraints[];
  play(): Promise<void>;
  delaySquares(): void;
  slide(draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void): void;
}
declare global {
  interface Window {
    cam: Cam;
  }
}

let browser: Browser;
const pages: { page: Page; errors: string[] }[] = [];

/** Call at the top of each test file. */
export function useBrowser(): void {
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(() => browser.close());
  afterEach(async () => {
    for (const { page, errors } of pages.splice(0)) {
      await page.context().close();
      expect(errors, 'errors in the page').toEqual([]);
    }
  });
}

export async function openApp(options: BrowserContextOptions = {}, query = ''): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 }, ...options });
  await context.addInitScript({ path: fileURLToPath(new URL('./camera.js', import.meta.url)) });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  pages.push({ page, errors });
  await page.goto(inject('url') + query);
  return page;
}

/** Open the settings panel and its second level. */
export async function openAdjust(page: Page): Promise<void> {
  await page.click('#adjust-toggle');
  await page.click('.fine summary');
}

export const text = async (page: Page, id: string) =>
  ((await page.locator(`#${id}`).textContent()) ?? '').trim();

/** Wait until the text of #id matches; fails with the last text seen. */
export async function waitForText(page: Page, id: string, re: RegExp, timeout = 20_000) {
  await expect.poll(() => text(page, id), { timeout, interval: 100 }).toMatch(re);
}

/** Mean colour (0..255) of a small area of the output around (u, v), each 0..1. */
export async function outputAt(page: Page, points: [number, number][]): Promise<Rgb[]> {
  const png = PNG.sync.read(await page.locator('#output').screenshot());
  return points.map(([u, v]) => {
    const sum: Rgb = [0, 0, 0];
    let n = 0;
    const r = Math.round(png.width / 50);
    const cx = Math.round(u * png.width);
    const cy = Math.round(v * png.height);
    for (let y = cy - r; y <= cy + r; y++) {
      for (let x = cx - r; x <= cx + r; x++) {
        const i = 4 * (y * png.width + x);
        for (let c = 0; c < 3; c++) sum[c]! += png.data[i + c]!;
        n++;
      }
    }
    return sum.map((s) => s / n) as Rgb;
  });
}

/** A slide of one colour. */
export const fill = (page: Page, color: string) =>
  page.evaluate((color) => {
    window.cam.slide((ctx, w, h) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, w, h);
    });
  }, color);

/** Lose the WebGL context, wait, and give it back. */
export async function loseContext(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const gl = document.querySelector<HTMLCanvasElement>('#output')!.getContext('webgl2')!;
    const ext = gl.getExtension('WEBGL_lose_context')!;
    ext.loseContext();
    await new Promise((r) => setTimeout(r, 300));
    ext.restoreContext();
    await new Promise((r) => setTimeout(r, 300));
  });
}

/** Corners of the synthetic 'wide' screen, as the ?corners= parameter. */
export const CORNERS =
  '?corners=' +
  [225 / 960, 90 / 540, 750 / 960, 117 / 540, 732 / 960, 450 / 540, 207 / 960, 423 / 540].join(',');

/** Play the calibration patterns and calibrate; returns the closing message. */
export async function calibrate(page: Page, cam: Partial<Cam>): Promise<string> {
  await page.evaluate(async (cam) => {
    Object.assign(window.cam, cam);
    await window.cam.play();
  }, cam);
  await page.click('#start');
  await waitForText(page, 'info', /rendering/);
  await page.click('#calibrate');
  await waitForText(page, 'message', /^Calibrated|could not be measured|No blinking/, 75_000);
  return text(page, 'message');
}
