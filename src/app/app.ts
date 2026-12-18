import { Camera, type TrackInfo } from '../capture/camera';
import { UNIT_SQUARE, type Quad } from '../geometry/homography';
import { parseQuad } from '../geometry/quad';
import { Renderer } from '../gl/renderer';
import { byId, showControl } from './dom';
import { RateMeter, runFrameLoop } from './loop';

/**
 * Wires the page's controls to the camera and the renderer.
 *
 * Until detection (#4) and manual handles (#5) exist, the screen corners come
 * from the URL, e.g. `?corners=0.1,0.1,0.9,0.15,0.85,0.9,0.12,0.8`
 * (normalized, TL TR BR BL), and default to the whole camera frame.
 */
export class App {
  private readonly camera: Camera;
  private readonly startButton = byId<HTMLButtonElement>('start');
  private readonly cameraSelect = byId<HTMLSelectElement>('camera-select');
  private readonly lockAuto = byId<HTMLInputElement>('lock-auto');
  private readonly exposure = byId<HTMLInputElement>('exposure');
  private readonly info = byId<HTMLSpanElement>('info');
  private readonly message = byId<HTMLParagraphElement>('message');
  private readonly cameraFrame = byId<HTMLDivElement>('camera-frame');
  private readonly outputFrame = byId<HTMLDivElement>('output-frame');
  private readonly outline = byId<SVGPolygonElement & HTMLElement>('quad-outline');
  private readonly outputCanvas = byId<HTMLCanvasElement>('output');
  private renderer: Renderer | null = null;
  private stopLoop: (() => void) | null = null;
  private readonly fps = new RateMeter();
  private trackText = '';
  private quad: Quad =
    parseQuad(new URLSearchParams(location.search).get('corners')) ?? UNIT_SQUARE;

  constructor() {
    this.camera = new Camera(byId<HTMLVideoElement>('video'));
    this.startButton.addEventListener('click', () => void this.startCamera());
    this.cameraSelect.addEventListener(
      'change',
      () => void this.startCamera(this.cameraSelect.value),
    );
    this.lockAuto.addEventListener('change', () => void this.applyLock());
    this.exposure.addEventListener('input', () => {
      void this.camera.setExposureCompensation(Number(this.exposure.value)).catch(() => undefined);
    });
    this.camera.video.addEventListener('resize', () => this.updateTrackInfo(this.camera.info()));
    this.outputCanvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.stopRendering();
      this.setMessage('The graphics context was lost. Restart the camera to continue.');
    });
    this.outputCanvas.addEventListener('webglcontextrestored', () => {
      this.renderer = null;
    });
    this.setQuad(this.quad);
  }

  setQuad(quad: Quad): void {
    this.quad = quad;
    this.outline.setAttribute('points', quad.map(([x, y]) => `${x},${y}`).join(' '));
  }

  async startCamera(deviceId?: string): Promise<void> {
    this.setMessage('');
    this.startButton.disabled = true;
    try {
      const info = await this.camera.start(deviceId);
      this.startButton.textContent = 'Restart camera';
      await this.populateCameras();
      this.lockAuto.checked = false;
      this.updateTrackInfo(info);
      this.startRendering();
    } catch (err) {
      this.setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      this.startButton.disabled = false;
    }
  }

  private startRendering(): void {
    this.stopRendering();
    try {
      this.renderer ??= new Renderer(this.outputCanvas);
    } catch (err) {
      this.setMessage(err instanceof Error ? err.message : String(err));
      return;
    }
    const renderer = this.renderer;
    let lastAspect = 0;
    this.stopLoop = runFrameLoop(this.camera.video, () => {
      if (renderer.isContextLost) return;
      if (!renderer.render({ video: this.camera.video, quad: this.quad })) return;
      if (renderer.aspect !== lastAspect) {
        lastAspect = renderer.aspect;
        this.outputFrame.style.aspectRatio = String(lastAspect);
      }
      this.fps.tick(performance.now());
      this.showInfo();
    });
  }

  private stopRendering(): void {
    this.stopLoop?.();
    this.stopLoop = null;
  }

  private showInfo(): void {
    const fps = this.fps.rate;
    this.info.textContent = `${this.trackText}${fps ? ` · rendering ${Math.round(fps)} fps` : ''}`;
  }

  private async populateCameras(): Promise<void> {
    const cameras = await this.camera.list();
    const current = this.camera.track?.getSettings().deviceId;
    this.cameraSelect.replaceChildren(
      ...cameras.map((c) => {
        const opt = document.createElement('option');
        opt.value = c.deviceId;
        opt.textContent = c.label;
        opt.selected = c.deviceId === current;
        return opt;
      }),
    );
    showControl(this.cameraSelect, cameras.length > 1);
  }

  private async applyLock(): Promise<void> {
    const ok = await this.camera.setAutoLocked(this.lockAuto.checked);
    if (!ok) {
      this.lockAuto.checked = false;
      this.setMessage('This camera doesn’t allow locking exposure and focus.');
    }
  }

  private updateTrackInfo(info: TrackInfo): void {
    if (info.width && info.height) {
      this.cameraFrame.style.aspectRatio = `${info.width} / ${info.height}`;
    }
    const fps = info.frameRate ? ` · camera ${Math.round(info.frameRate)} fps` : '';
    this.trackText = info.width ? `${info.width}×${info.height}${fps}` : '';
    this.showInfo();

    showControl(this.lockAuto, info.canLock);
    const comp = info.exposureCompensation;
    showControl(this.exposure, comp !== undefined && comp.max > comp.min);
    if (comp) {
      this.exposure.min = String(comp.min);
      this.exposure.max = String(comp.max);
      this.exposure.step = String(comp.step || 0.1);
      this.exposure.value = String(comp.value);
    }
  }

  protected setMessage(text: string): void {
    this.message.textContent = text;
  }
}
