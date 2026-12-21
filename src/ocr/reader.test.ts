import { describe, expect, it, vi } from 'vitest';
import { TextReader, tidyText } from './reader';

describe('tidyText', () => {
  it('trims line ends and collapses blank runs', () => {
    expect(tidyText('Title  \n\n\n\nline one \nline two\n\n')).toBe('Title\n\nline one\nline two');
  });
});

describe('TextReader', () => {
  const image = {} as HTMLCanvasElement;
  const fakeWorker = () => ({
    recognize: vi.fn().mockResolvedValue({ data: { text: 'hi', confidence: 90 } }),
    terminate: vi.fn().mockResolvedValue(undefined),
  });

  it('tries again after a failed start', async () => {
    const worker = fakeWorker();
    const create = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(worker);
    const r = new TextReader(1000, create);
    await expect(r.read(image)).rejects.toThrow('offline');
    expect(r.loaded).toBe(false);
    expect((await r.read(image)).text).toBe('hi');
    await r.dispose();
  });

  it('frees the recognizer once idle', async () => {
    vi.useFakeTimers();
    const worker = fakeWorker();
    const r = new TextReader(1000, vi.fn().mockResolvedValue(worker));
    await r.read(image);
    vi.advanceTimersByTime(900);
    expect(r.loaded).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(r.loaded).toBe(false);
    vi.useRealTimers();
  });
});
