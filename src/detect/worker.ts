/// <reference lib="webworker" />
import { detectScreen } from './detector';
import { rgbaToGray } from './image';
import type { DetectRequest, DetectResponse } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = (e: MessageEvent<DetectRequest>) => {
  const { id, width, height, rgba, previous } = e.data;
  const start = performance.now();
  const gray = rgbaToGray(new Uint8ClampedArray(rgba), width, height);
  const result = detectScreen(gray, { previous });
  const response: DetectResponse = { id, ...result, ms: performance.now() - start };
  self.postMessage(response);
};
