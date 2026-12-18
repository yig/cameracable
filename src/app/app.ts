import { Camera, type TrackInfo } from '../capture/camera';
import { byId, showControl } from './dom';

/** Wires the page's controls to the camera. */
export class App {
  private readonly camera: Camera;
  private readonly startButton = byId<HTMLButtonElement>('start');
  private readonly cameraSelect = byId<HTMLSelectElement>('camera-select');
  private readonly lockAuto = byId<HTMLInputElement>('lock-auto');
  private readonly exposure = byId<HTMLInputElement>('exposure');
  private readonly info = byId<HTMLSpanElement>('info');
  private readonly message = byId<HTMLParagraphElement>('message');
  private readonly cameraFrame = byId<HTMLDivElement>('camera-frame');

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
    } catch (err) {
      this.setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      this.startButton.disabled = false;
    }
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
    const fps = info.frameRate ? ` · ${Math.round(info.frameRate)} fps` : '';
    this.info.textContent = info.width ? `${info.width}×${info.height}${fps}` : '';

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
