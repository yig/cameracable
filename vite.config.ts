import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => ({
  // Relative base so the build works at https://<user>.github.io/cameracable/.
  base: './',
  // `npm run dev:https` uses a self-signed certificate so phones on the LAN
  // get a secure context, which camera access requires.
  plugins: mode === 'https' ? [basicSsl()] : [],
  build: {
    target: 'es2022',
  },
  test: {
    include: ['src/**/*.test.ts'],
  },
}));
