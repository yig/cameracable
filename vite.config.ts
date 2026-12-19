import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import basicSsl from '@vitejs/plugin-basic-ssl';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * Emit the service worker (src/pwa/sw.ts) as `sw.js` at the site root, with
 * the list of every built and public file filled in for precaching.
 */
function precachePlugin(): Plugin {
  return {
    name: 'cameracable-precache',
    apply: 'build',
    generateBundle(_options, bundle) {
      const sw = Object.values(bundle).find((f) => f.type === 'chunk' && f.name === 'sw');
      if (!sw || sw.type !== 'chunk') return;
      const files = [
        ...Object.keys(bundle).filter((f) => f !== sw.fileName),
        ...readdirSync('public'),
      ].sort();
      // The HTML pages are emitted after this hook runs, so name them here.
      const urls = [...new Set(['./', 'index.html', 'calibrate.html', ...files])];
      const version = createHash('sha256').update(urls.join('\n')).digest('hex').slice(0, 12);
      sw.code = sw.code
        .replace('PRECACHE_MANIFEST', JSON.stringify(urls).replace(/'/g, "\\'"))
        .replace('PRECACHE_VERSION', version);
    },
  };
}

export default defineConfig(({ mode }) => ({
  // Relative base so the build works at https://<user>.github.io/cameracable/.
  base: './',
  // `npm run dev:https` uses a self-signed certificate so phones on the LAN
  // get a secure context, which camera access requires.
  plugins: [precachePlugin(), ...(mode === 'https' ? [basicSsl()] : [])],
  build: {
    target: 'es2022',
    rollupOptions: {
      input: { index: 'index.html', calibrate: 'calibrate.html', sw: 'src/pwa/sw.ts' },
      // The service worker needs a fixed name at the root to control the app.
      output: { entryFileNames: (c) => (c.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js') },
    },
  },
  test: {
    include: ['src/**/*.test.ts'],
  },
}));
