/**
 * A synthetic camera for the browser tests, injected before the app loads:
 * getUserMedia returns a canvas stream showing a tilted screen on a desk,
 * seen by a camera with a colour cast, vignetting, haze, blur and (if
 * `auto`) automatic exposure. Controlled through `window.cam`.
 */
(() => {
  const W = 960;
  const H = 540;
  const SHAPES = {
    wide: { aspect: 16 / 9, quad: [225, 90, 750, 117, 732, 450, 207, 423] },
    upright: { aspect: 9 / 16, quad: [350, 30, 610, 36, 604, 500, 346, 492] },
  };
  const CAST = [1, 0.88, 0.72];
  const toLinear = (s) => (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
  // Camera tone curve (a little contrasty) and sRGB coding, 0..1 → byte.
  const CODE = new Uint8ClampedArray(4097);
  for (let i = 0; i <= 4096; i++) {
    const l = (i / 4096) ** 0.9;
    CODE[i] = 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055);
  }
  const LINEAR = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));

  const cam = {
    shape: 'wide',
    /** Exposure factor on top of the automatic one. */
    gain: 1,
    auto: false,
    /** The camera moved, in fractions of the frame. */
    shift: 0,
    /** 'patterns' (the calibration page) or a function drawing a slide on a 2D canvas. */
    content: null,
    streams: [],
    /** Constraints the app asked for, one per start. */
    requests: [],
  };
  window.cam = cam;
  // The page's own clock for the patterns, like calibrate.html.
  let patterns = null;
  cam.play = async () => {
    const m = await import('/src/calibration/patterns.ts');
    const { aspect } = SHAPES[cam.shape];
    const list = m.phases(aspect).map((p) => render((u, v) => m.colorAt(p, u, v, aspect)));
    patterns = { list, holdMs: 1000 * m.HOLD_S, start: performance.now() };
    cam.content = 'patterns';
  };
  /**
   * A slow GPU: what is read back while the last pattern (the squares) shows
   * only arrives once the next one does.
   */
  cam.delaySquares = () => {
    const gl = WebGL2RenderingContext.prototype;
    const { fenceSync, clientWaitSync } = gl;
    const readyAt = new WeakMap();
    gl.fenceSync = function (...args) {
      const fence = fenceSync.apply(this, args);
      if (fence && patterns) {
        const cycle = patterns.list.length * patterns.holdMs;
        const t = (performance.now() - patterns.start) % cycle;
        if (t >= cycle - patterns.holdMs) readyAt.set(fence, performance.now() + cycle - t + 250);
      }
      return fence;
    };
    gl.clientWaitSync = function (fence, ...args) {
      if (performance.now() < (readyAt.get(fence) ?? 0)) return this.TIMEOUT_EXPIRED;
      return clientWaitSync.call(this, fence, ...args);
    };
  };
  cam.slide = (draw) => {
    const { aspect } = SHAPES[cam.shape];
    const c = document.createElement('canvas');
    c.width = aspect >= 1 ? 1280 : 720;
    c.height = Math.round(c.width / aspect);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    draw(ctx, c.width, c.height);
    const img = ctx.getImageData(0, 0, c.width, c.height);
    // Average 2×2 so small text does not alias.
    cam.content = render((u, v) => {
      const out = [0, 0, 0];
      for (const [dx, dy] of [
        [-0.35, -0.35],
        [0.35, -0.35],
        [-0.35, 0.35],
        [0.35, 0.35],
      ]) {
        const x = Math.min(c.width - 1, Math.max(0, Math.floor(u * c.width + dx)));
        const y = Math.min(c.height - 1, Math.max(0, Math.floor(v * c.height + dy)));
        for (let k = 0; k < 3; k++) out[k] += img.data[4 * (y * c.width + x) + k] / 255 / 4;
      }
      return out;
    });
  };

  /** Inverse homography of the current shape: camera pixel → screen (u, v). */
  function unproject() {
    const q = SHAPES[cam.shape].quad;
    const p = [0, 1, 2, 3].map((i) => [q[2 * i] + cam.shift * W, q[2 * i + 1]]);
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = p;
    const dx1 = x1 - x2;
    const dx2 = x3 - x2;
    const dy1 = y1 - y2;
    const dy2 = y3 - y2;
    const sx = x0 - x1 + x2 - x3;
    const sy = y0 - y1 + y2 - y3;
    const det = dx1 * dy2 - dx2 * dy1;
    const g = (sx * dy2 - dx2 * sy) / det;
    const h = (dx1 * sy - sx * dy1) / det;
    const m = [
      x1 - x0 + g * x1,
      x3 - x0 + h * x3,
      x0,
      y1 - y0 + g * y1,
      y3 - y0 + h * y3,
      y0,
      g,
      h,
      1,
    ];
    const [a, b, c, d, e, f, gg, hh, i] = m;
    const inv = [
      e * i - f * hh,
      c * hh - b * i,
      b * f - c * e,
      f * gg - d * i,
      a * i - c * gg,
      c * d - a * f,
      d * hh - e * gg,
      b * gg - a * hh,
      a * e - b * d,
    ];
    return (x, y) => {
      const w = inv[6] * x + inv[7] * y + inv[8];
      return [(inv[0] * x + inv[1] * y + inv[2]) / w, (inv[3] * x + inv[4] * y + inv[5]) / w];
    };
  }

  /** Linear light reaching the camera, and its mean over the screen. */
  function render(colorAt) {
    const light = new Float32Array(W * H * 3);
    const at = unproject();
    let sum = 0;
    let n = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = 3 * (y * W + x);
        const [u, v] = at(x + 0.5, y + 0.5);
        if (u >= 0 && u < 1 && v >= 0 && v < 1) {
          const s = colorAt(u, v);
          const vignette = 1 - 0.5 * ((u - 0.5) ** 2 + (v - 0.5) ** 2);
          const haze = 0.02 + 0.03 * (1 - u);
          for (let k = 0; k < 3; k++) {
            const l = 0.7 * CAST[k] * vignette * LINEAR[Math.round(255 * s[k])] + haze;
            light[i + k] = l;
            sum += l;
          }
          n += 3;
        } else {
          // A desk with soft patches.
          const d = 0.06 + 0.03 * Math.sin((x - cam.shift * W) / 40) * Math.cos(y / 30);
          for (let k = 0; k < 3; k++) light[i + k] = d * (1 - 0.1 * k);
        }
      }
    }
    return { light, mean: sum / n };
  }

  const raw = document.createElement('canvas');
  const view = document.createElement('canvas');
  for (const c of [raw, view]) {
    c.width = W;
    c.height = H;
  }
  const rawCtx = raw.getContext('2d');
  const viewCtx = view.getContext('2d');
  const image = rawCtx.createImageData(W, H);
  image.data.fill(255);
  let exposure = 1;
  let shown = '';
  let ids = 0;
  const keys = new WeakMap();

  function tick() {
    let scene = cam.content;
    if (scene === 'patterns') {
      const k = Math.floor((performance.now() - patterns.start) / patterns.holdMs);
      scene = patterns.list[k % patterns.list.length];
    }
    if (!scene) return;
    // A dark scene is exposed up to about twice as long as a bright one.
    const target = cam.auto ? 1 / (0.6 + 1.2 * scene.mean) : 1;
    exposure += 0.3 * (target - exposure);
    const gain = Math.round(200 * exposure * cam.gain) / 200;
    if (!keys.has(scene)) keys.set(scene, ++ids);
    const key = `${keys.get(scene)} ${gain}`;
    if (key !== shown) {
      shown = key;
      const { light } = scene;
      const px = image.data;
      for (let i = 0, j = 0; i < light.length; i += 3, j += 4) {
        px[j] = CODE[Math.min(4096, (4096 * gain * light[i]) | 0)];
        px[j + 1] = CODE[Math.min(4096, (4096 * gain * light[i + 1]) | 0)];
        px[j + 2] = CODE[Math.min(4096, (4096 * gain * light[i + 2]) | 0)];
      }
      rawCtx.putImageData(image, 0, 0);
    }
    viewCtx.filter = 'blur(1px)';
    viewCtx.drawImage(raw, 0, 0);
  }

  navigator.mediaDevices.enumerateDevices = async () =>
    ['Desk camera', 'Phone camera'].map((label, i) => ({
      kind: 'videoinput',
      deviceId: `cam${i}`,
      label,
    }));
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    cam.requests.push(constraints);
    if (!cam.content)
      cam.slide((ctx, w, h) => ((ctx.fillStyle = '#fff'), ctx.fillRect(0, 0, w, h)));
    tick();
    await new Promise((r) => setTimeout(r, 50)); // cameras take a moment
    const stream = view.captureStream(15);
    cam.streams.push(stream);
    return stream;
  };
  setInterval(tick, 66);
})();
