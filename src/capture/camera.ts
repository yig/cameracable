import {
  autoModeConstraints,
  buildConstraints,
  canLockAuto,
  describeCameraError,
  errorName,
  exposureHeld,
  fasterConstraints,
  type ExtendedCapabilities,
} from './constraints';

const DEVICE_KEY = 'cameracable.deviceId';

export interface CameraInfo {
  deviceId: string;
  label: string;
}

export interface TrackInfo {
  width: number;
  height: number;
  frameRate?: number;
  label: string;
  canLock: boolean;
  exposureCompensation?: { min: number; max: number; step: number; value: number };
}

export class CameraError extends Error {
  override name = 'CameraError';
}

/** Owns one camera stream at a time and the video element showing it. */
export class Camera {
  private stream: MediaStream | null = null;
  /** Picture width to ask the camera for, pixels (used by the next `start`). */
  idealWidth = 3840;
  /** Pictures a second to ask for, 30 or 60 (used by the next `start`). */
  idealFps = 60;
  /** Called when the camera stops by itself (unplugged, taken by a call…). */
  onEnded: () => void = () => undefined;
  /** The `generation` being opened, while it is. */
  private opening = -1;
  /** Counts starts and stops, so a stream that arrives too late is dropped. */
  private generation = 0;

  constructor(readonly video: HTMLVideoElement) {
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
  }

  get track(): MediaStreamTrack | null {
    return this.stream?.getVideoTracks()[0] ?? null;
  }

  /** Running, or about to be. */
  get active(): boolean {
    return this.stream !== null || this.opening === this.generation;
  }

  /** Id of the camera used last, also on earlier visits. */
  get remembered(): string | undefined {
    return localStorage.getItem(DEVICE_KEY) ?? undefined;
  }

  /**
   * Start the camera; uses the remembered device unless one is given.
   * Returns null if a newer start or a stop overtook this one.
   */
  async start(deviceId?: string): Promise<TrackInfo | null> {
    this.stop();
    const generation = this.generation;
    this.opening = generation;
    let stream: MediaStream;
    const wanted = deviceId ?? this.remembered;
    try {
      stream = await navigator.mediaDevices.getUserMedia(
        buildConstraints(wanted, this.idealWidth, this.idealFps),
      );
    } catch (err) {
      if (generation !== this.generation) return null;
      this.opening = -1;
      // A remembered camera may have been unplugged: fall back to any camera.
      if (
        wanted &&
        !deviceId &&
        ['OverconstrainedError', 'NotFoundError'].includes(errorName(err))
      ) {
        localStorage.removeItem(DEVICE_KEY);
        return this.start();
      }
      throw new CameraError(describeCameraError(err));
    }
    if (generation !== this.generation) {
      stream.getTracks().forEach((t) => t.stop());
      return null;
    }
    this.stream = stream;
    this.opening = -1;
    this.track?.addEventListener('ended', () => {
      if (this.stream === stream) this.onEnded();
    });
    const id = this.track?.getSettings().deviceId;
    if (id) localStorage.setItem(DEVICE_KEY, id);

    const faster = fasterConstraints(
      this.track?.getSettings() ?? {},
      this.capabilities().frameRate?.max,
    );
    // (At 1080p and less the first request asked for it already.)
    if (faster && this.idealWidth > 1920 && this.idealFps > 30) {
      await this.track?.applyConstraints(faster).catch(() => undefined);
      if (generation !== this.generation) return null;
    }

    this.video.srcObject = this.stream;
    await this.video.play().catch(() => undefined);
    await waitForDimensions(this.video);
    return generation === this.generation ? this.info() : null;
  }

  stop(): void {
    this.generation++;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  /** Cameras on this device. Labels are only filled in after permission. */
  async list(): Promise<CameraInfo[]> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'videoinput')
      .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }));
  }

  info(): TrackInfo {
    const track = this.track;
    const settings = track?.getSettings() ?? {};
    const caps = this.capabilities();
    const comp = caps.exposureCompensation;
    const compValue = (settings as { exposureCompensation?: number }).exposureCompensation;
    return {
      width: this.video.videoWidth || settings.width || 0,
      height: this.video.videoHeight || settings.height || 0,
      frameRate: settings.frameRate,
      label: track?.label ?? '',
      canLock: canLockAuto(caps),
      exposureCompensation:
        comp && compValue !== undefined ? { ...comp, value: compValue } : undefined,
    };
  }

  /** Whether exposure and white balance are held right now (see `exposureHeld`). */
  get exposureHeld(): boolean {
    return exposureHeld((this.track?.getSettings() ?? {}) as Record<string, string>);
  }

  /**
   * Freeze (or release) auto focus, exposure and white balance, those the
   * camera has modes for. True if anything was applied; whether exposure is
   * among them is `exposureHeld`.
   */
  async setAutoLocked(lock: boolean): Promise<boolean> {
    const track = this.track;
    if (!track) return false;
    const modes = autoModeConstraints(this.capabilities(), lock);
    if (Object.keys(modes).length === 0) return false;
    try {
      await track.applyConstraints({ advanced: [modes as MediaTrackConstraintSet] });
      return true;
    } catch {
      return false;
    }
  }

  async setExposureCompensation(value: number): Promise<void> {
    await this.track?.applyConstraints({
      advanced: [{ exposureCompensation: value } as MediaTrackConstraintSet],
    });
  }

  private capabilities(): ExtendedCapabilities {
    const track = this.track;
    // getCapabilities is missing in some browsers (older Firefox).
    if (!track || typeof track.getCapabilities !== 'function') return {};
    return track.getCapabilities() as ExtendedCapabilities;
  }
}

function waitForDimensions(video: HTMLVideoElement): Promise<void> {
  if (video.videoWidth > 0) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      video.removeEventListener('loadedmetadata', done);
      video.removeEventListener('resize', done);
      resolve();
    };
    video.addEventListener('loadedmetadata', done);
    video.addEventListener('resize', done);
  });
}
