/**
 * Replay each prepared photo (see prepare.py) through the real app in Chrome
 * with a fake camera and the photo's true corners, present it full screen
 * at a projector's size, and screenshot each enhancement setting; then turn
 * on Sharp text and record which fonts it matched and how long it took.
 *
 * Usage: node eval/replay/run.mjs [name-filter]   (after prepare.py)
 * Env: REPLAY_SIZE=1920x1080 (projector), REPLAY_TIMEOUT=900 (s, per photo)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = join(root, 'eval', 'out', 'replay');
const [W, H] = (process.env.REPLAY_SIZE ?? '1920x1080').split('x').map(Number);
const timeout = Number(process.env.REPLAY_TIMEOUT ?? 900) * 1000;
const filter = process.argv[2] ?? '';
const cases = JSON.parse(readFileSync(join(out, 'cases.json'), 'utf8')).filter((c) =>
  c.name.includes(filter),
);

// No file watching or hot reload: editing the source mid-run must not
// reload a page that is in the middle of a replay.
const server = await createServer({
  root,
  logLevel: 'error',
  server: { port: 0, hmr: false, watch: null },
});
await server.listen();
const base = server.resolvedUrls.local[0];

/** The user's own Chrome where installed (its system fonts are the point), else Playwright's. */
async function launch(clip) {
  const args = [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    `--use-file-for-fake-video-capture=${clip}`,
  ];
  try {
    return await chromium.launch({ channel: 'chrome', args });
  } catch {
    return await chromium.launch({ args });
  }
}

const results = [];
for (const c of cases) {
  const browser = await launch(join(out, `${c.name}.y4m`));
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}?corners=${c.corners}`);
  await page.click('#start');
  await page.waitForTimeout(3000);
  await page.click('#present');
  await page.waitForTimeout(2000);
  const set = (id, on) =>
    page.evaluate(
      ([id, on]) => {
        const e = document.getElementById(id);
        if (e.checked !== on) {
          e.checked = on;
          e.dispatchEvent(new Event('change', { bubbles: true }));
        }
      },
      [id, on],
    );
  // Each screenshot must show the setting it is named after, however slow
  // the GPU: do not let the app shed steps to keep up with the camera.
  await set('keep-up', false);
  const shot = async (tag) => {
    await page.waitForTimeout(3500); // let the running average settle
    await page.screenshot({ path: join(out, `${c.name}_${tag}.png`) });
    return page.locator('#info').textContent();
  };
  const r = { name: c.name, browser: browser.version(), info: {} };
  await set('enhance', false);
  r.info.raw = await shot('raw');
  await set('enhance', true);
  await set('super-res', false);
  r.info.sharpen = await shot('sharpen');
  await set('super-res', true);
  r.info.sr = await shot('sr');
  const t0 = Date.now();
  await set('sharp-text', true);
  try {
    await page.waitForFunction(
      () => /Sharp text:|Could not/.test(document.getElementById('message').textContent),
      null,
      { timeout },
    );
    r.sharpText = await page.locator('#message').textContent();
  } catch {
    r.sharpText = `timed out after ${timeout / 1000} s`;
  }
  r.sharpTextSeconds = (Date.now() - t0) / 1000;
  r.info.sharptext = await shot('sharptext');
  r.errors = errors;
  console.log(`${c.name}: ${r.sharpText} (${r.sharpTextSeconds.toFixed(1)} s)`);
  results.push(r);
  await browser.close();
}
writeFileSync(join(out, 'results.json'), JSON.stringify({ size: [W, H], results }, null, 1));
await server.close();
