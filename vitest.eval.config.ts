import { defineConfig } from 'vitest/config';

// The detection benchmark: slower than unit tests, run with `npm run eval`.
export default defineConfig({
  test: {
    include: ['eval/**/*.test.ts'],
    silent: false,
  },
});
