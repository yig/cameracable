/// <reference lib="webworker" />
import type { Quad } from '../geometry/homography';
import { detectScreen } from './detector';
import { rgbaToGray } from './image';
import type { WorkerRequest, WorkerResponse } from './protocol';
import { refineQuad } from './refine';

declare const self: DedicatedWorkerGlobalScope;

const scale = (q: Quad, sx: number, sy: number): Quad =>
  q.map(([x, y]) => [x * sx, y * sy]) as unknown as Quad;

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  const start = performance.now();
  const gray = rgbaToGray(new Uint8ClampedArray(req.rgba), req.width, req.height);
  let response: WorkerResponse;
  if (req.kind === 'detect') {
    const result = detectScreen(gray, { previous: req.previous });
    response = { kind: 'detect', id: req.id, ...result, ms: performance.now() - start };
  } else {
    const r = refineQuad(gray, scale(req.quad, req.width, req.height));
    response = {
      kind: 'refine',
      id: req.id,
      quad: r ? scale(r.quad, 1 / req.width, 1 / req.height) : null,
      residual: r?.residual ?? NaN,
      ms: performance.now() - start,
    };
  }
  self.postMessage(response);
};
