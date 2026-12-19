import type { Worker as TesseractWorker } from 'tesseract.js';
import type { OcrPage } from '../sharp-text/layout';

/**
 * Text recognition on the straightened screen with Tesseract.js, loaded on
 * first use. Everything it needs (worker, WASM engine, English model) is
 * served from the app's own `ocr/` folder (see `ocrAssetsPlugin` in
 * vite.config.ts), so it works offline once used and sends nothing anywhere.
 */
export class TextReader {
  private worker: Promise<TesseractWorker> | null = null;

  /** Whether the recognizer has been started (its files are loaded). */
  get loaded(): boolean {
    return this.worker !== null;
  }

  /** Recognize the text in `image` (straightened, upright). */
  async read(image: HTMLCanvasElement): Promise<{ text: string; confidence: number }> {
    const worker = await (this.worker ??= this.start());
    const { data } = await worker.recognize(image);
    return { text: tidyText(data.text), confidence: data.confidence / 100 };
  }

  /** Recognize the text with its layout: blocks, lines and word boxes in pixels. */
  async readLayout(image: HTMLCanvasElement): Promise<OcrPage> {
    const worker = await (this.worker ??= this.start());
    const { data } = await worker.recognize(image, {}, { blocks: true });
    return data;
  }

  async dispose(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    if (w) await (await w).terminate();
  }

  private async start(): Promise<TesseractWorker> {
    const { createWorker, OEM } = await import('tesseract.js');
    const base = new URL('ocr/', location.href).href;
    return createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: `${base}worker.min.js`,
      corePath: base,
      langPath: base,
      gzip: true,
      workerBlobURL: false,
      // The service worker caches these files; skip Tesseract's IndexedDB copy.
      cacheMethod: 'none',
    });
  }
}

/** Trim trailing spaces and collapse runs of blank lines. */
export function tidyText(text: string): string {
  return text
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
