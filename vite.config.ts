import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, readdirSync } from 'node:fs';
import basicSsl from '@vitejs/plugin-basic-ssl';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * Tesseract.js files for text recognition (src/ocr/reader.ts), served from
 * the app's own `ocr/` folder instead of a CDN. Only the LSTM engine builds
 * are needed; Tesseract picks the one the browser supports.
 */
const OCR_ASSETS: Record<string, string> = {
  'ocr/worker.min.js': 'node_modules/tesseract.js/dist/worker.min.js',
  'ocr/tesseract-core-lstm.wasm.js': 'node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js',
  'ocr/tesseract-core-simd-lstm.wasm.js':
    'node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'ocr/tesseract-core-relaxedsimd-lstm.wasm.js':
    'node_modules/tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js',
  'ocr/eng.traineddata.gz': 'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
};

function ocrAssetsPlugin(): Plugin {
  return {
    name: 'cameracable-ocr-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0]!.replace(/^\//, '');
        const file = OCR_ASSETS[path];
        if (!file) return next();
        res.setHeader(
          'Content-Type',
          path.endsWith('.js') ? 'text/javascript' : 'application/gzip',
        );
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const [fileName, file] of Object.entries(OCR_ASSETS)) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(file) });
      }
    },
  };
}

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
        // Text recognition files are large and optional: cached on first use.
        ...Object.keys(bundle).filter((f) => f !== sw.fileName && !f.startsWith('ocr/')),
        ...readdirSync('public'),
      ].sort();
      // The HTML pages are emitted after this hook runs, so name them here.
      const urls = [...new Set(['./', 'index.html', 'calibrate.html', ...files])];
      // Hash what the files say, not just their names: pages, icons and
      // manifests keep their names when they change.
      const hash = createHash('sha256').update(urls.join('\n'));
      for (const name of ['index.html', 'calibrate.html']) hash.update(readFileSync(name));
      for (const name of readdirSync('public').sort()) hash.update(readFileSync(`public/${name}`));
      const version = hash.digest('hex').slice(0, 12);
      const ocr = createHash('sha256');
      for (const file of Object.values(OCR_ASSETS)) ocr.update(readFileSync(file));
      sw.code = sw.code
        .replace('PRECACHE_MANIFEST', JSON.stringify(urls).replace(/'/g, "\\'"))
        .replace('PRECACHE_VERSION', version)
        .replace('OCR_VERSION', ocr.digest('hex').slice(0, 12));
    },
  };
}

export default defineConfig(({ mode }) => ({
  // Relative base so the build works at https://<user>.github.io/cameracable/.
  base: './',
  // `npm run dev:https` uses a self-signed certificate so phones on the LAN
  // get a secure context, which camera access requires.
  plugins: [ocrAssetsPlugin(), precachePlugin(), ...(mode === 'https' ? [basicSsl()] : [])],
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
