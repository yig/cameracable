import { defineConfig } from 'vitest/config';

/** Tests of the whole app in Chromium, with a synthetic camera (see e2e/). */
export default defineConfig({
  test: {
    include: ['e2e/**/*.e2e.ts'],
    globalSetup: './e2e/setup.ts',
    testTimeout: 120_000,
    hookTimeout: 30_000,
    // Software rendering is slow; more pages at once would starve each other.
    maxWorkers: 2,
    expect: { poll: { timeout: 15_000 } },
  },
});
