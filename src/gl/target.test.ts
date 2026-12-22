import { describe, expect, it, vi } from 'vitest';
import { VideoTexture } from './target';

describe('VideoTexture', () => {
  it('copies every frame with texImage2D, the only call Safari does on the GPU', () => {
    const gl = {
      createTexture: () => ({}),
      bindTexture: vi.fn(),
      texParameteri: vi.fn(),
      texImage2D: vi.fn(),
      texSubImage2D: vi.fn(),
      RGBA: 6408,
      UNSIGNED_BYTE: 5121,
      TEXTURE_2D: 3553,
    };
    const video = { readyState: 4, HAVE_CURRENT_DATA: 2, videoWidth: 1920, videoHeight: 1080 };
    const texture = new VideoTexture(gl as unknown as WebGL2RenderingContext);
    for (let i = 0; i < 3; i++) {
      expect(texture.update(video as unknown as HTMLVideoElement)).toBe(true);
    }
    expect(gl.texSubImage2D).not.toHaveBeenCalled();
    expect(gl.texImage2D.mock.calls).toEqual(
      Array.from({ length: 3 }, () => [3553, 0, 6408, 6408, 5121, video]),
    );
  });
});
