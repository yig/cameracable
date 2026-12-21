import { Camera, type TrackInfo } from '../capture/camera';
import { UNIT_SQUARE, type Quad } from '../geometry/homography';
import { COMMON_RATIOS, estimateAspect, snapAspect } from '../geometry/aspect';
import { parseQuad, toPixels } from '../geometry/quad';
import { Calibration, brightestMean, isWhitePhase } from '../detect/calibration';
import { buildCalibration, classify, templates } from '../calibration/measure';
import { CYCLE_S, PHASE_COUNT } from '../calibration/patterns';
import { luma, rgbaToLinear, type RgbImage } from '../quality/color';
import { DetectorClient, grabFrame } from '../detect/client';
import { DETECT_WIDTH_PX } from '../detect/constants';
import { rgbaToGray } from '../detect/image';
import type { DetectResponse } from '../detect/protocol';
import { Renderer } from '../gl/renderer';
import type { Stats } from '../quality/enhancer';
import { TextReader } from '../ocr/reader';
import { drawSharpText } from '../sharp-text/fonts';
import { ChangeWatcher, thumbDifference } from '../sharp-text/change';
import { linesFromOcr, type StyledLine } from '../sharp-text/layout';
import { styleLines } from '../sharp-text/sharp-text';
import { MATCH_BLURS, blursAround } from '../sharp-text/match';
import { Tracker } from '../track/tracker';
import { isHandheld } from '../platform/device';
import { KeepAwake } from '../platform/wake-lock';
import { Enhancer } from '../quality/enhancer';
import { SpeedGovernor } from './speed';
import type { Profiler } from '../gl/profiler';
import { CornerEditor } from '../ui/corner-editor';
import { Presenter, pickPresentationScreen } from '../ui/presenter';
import { ProjectorWindow } from '../ui/projector-window';
import { byId, showControl } from './dom';
import { RateMeter, runFrameLoop } from './loop';

/**
 * Wires the page's controls to the camera and the renderer.
 *
 * Screen corners come from the detector. For debugging they can be fixed
 * from the URL, e.g. `?corners=0.1,0.1,0.9,0.15,0.85,0.9,0.12,0.8`
 * (normalized, TL TR BR BL), which turns auto-detection off. Press D to show
 * every detection candidate.
 */
export class App {
  private readonly camera: Camera;
  private readonly startButton = byId<HTMLButtonElement>('start');
  private readonly cameraSelect = byId<HTMLSelectElement>('camera-select');
  private readonly resolution = byId<HTMLSelectElement>('resolution');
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
  private readonly autoDetect = byId<HTMLInputElement>('auto-detect');
  private readonly detectStatus = byId<HTMLSpanElement>('detect-status');
  private readonly candidatesLayer = byId<SVGGElement & HTMLElement>('candidates');
  private readonly tapButton = byId<HTMLButtonElement>('tap-corners');
  private readonly editor: CornerEditor;
  private manual = false;
  private detector: DetectorClient | null = null;
  private readonly calibrateButton = byId<HTMLButtonElement>('calibrate');
  private readonly readTextButton = byId<HTMLButtonElement>('read-text');
  private readonly textPanel = byId<HTMLDialogElement>('text-panel');
  private readonly textOutput = byId<HTMLTextAreaElement>('text-output');
  private readonly textReader = new TextReader();
  /** Set while looking for the calibration page on the shared screen. */
  private calibrating: {
    calibration: Calibration;
    canvas: HTMLCanvasElement;
    lastFrame: number;
    /** Whether this calibration locked the camera (released if it fails). */
    lockedByUs: boolean;
    /** Whether exposure and white balance stay fixed (locked). */
    locked: boolean;
    /**
     * Once found: corners (detection pixels), the white phase's brightness,
     * and what is left to do: refine the corners on a white frame, lock the
     * camera, then measure every pattern of the cycle.
     */
    found: {
      quad: Quad;
      bright: number;
      stage: 'refine' | 'refining' | 'lock' | 'measure';
      since: number;
    } | null;
    /** While measuring: camera images of each phase, sorted by `classify`. */
    measuring: {
      /** Expected luma of each phase at the statistics' size. */
      tpl: Float32Array[];
      width: number;
      height: number;
      samples: RgbImage[][];
      /** Phase of the previous statistics image (null: none or unclear). */
      last: number | null;
      /** A full-size image of the squares phase, for the blur. */
      sharp: { gray: Float32Array; width: number; height: number } | null;
      start: number;
    } | null;
  } | null = null;
  /** Camera blur from the last calibration, σ in pixels of an output `width` wide. */
  private cameraBlur: { sigma: number; width: number } | null = null;
  private readonly tracker = new Tracker();
  private readonly lockButton = byId<HTMLButtonElement>('lock-corners');
  private lastConfidence = 0;
  private readonly enhanceToggle = byId<HTMLInputElement>('enhance');
  private readonly moireToggle = byId<HTMLInputElement>('reduce-moire');
  private readonly denoiseToggle = byId<HTMLInputElement>('denoise');
  private readonly sharpenToggle = byId<HTMLInputElement>('sharpen');
  private readonly superResToggle = byId<HTMLInputElement>('super-res');
  private readonly keepUpToggle = byId<HTMLInputElement>('keep-up');
  private readonly speed = new SpeedGovernor();
  /** Per-pass timing, with `?profile` in the URL. */
  private profiler: Profiler | null = null;
  private profileText = '';
  private lastProfile = 0;
  /** What keeping up with the camera turned off, for the info line. */
  private shed: string[] = [];
  private readonly sharpTextToggle = byId<HTMLInputElement>('sharp-text');
  /** Notices slide changes, to drop sharp text and redo it on the new content. */
  private readonly contentWatcher = new ChangeWatcher(CONTENT_CHANGE);
  private sharpTextBusy = false;
  private lastContentCheck = 0;
  private readonly enhancer = new Enhancer();
  private lastStats = 0;
  private readonly aspectSelect = byId<HTMLSelectElement>('aspect-select');
  /** Measured width / height of the screen (before snapping). */
  private measuredAspect = 16 / 9;
  /** Edge-fit residual of the last refinement (pixels), if any. */
  private refined: number | null = null;
  private readonly presentButton = byId<HTMLButtonElement>('present');
  private readonly pauseButton = byId<HTMLButtonElement>('pause');
  /** Frozen: the output keeps showing its last image. */
  private paused = false;
  /** Set while waiting for the browser to give back a lost WebGL context. */
  private contextTimer = 0;
  private hintTimer = 0;
  private readonly displaySelect = byId<HTMLSelectElement>('display-select');
  private readonly chooseDisplayButton = byId<HTMLButtonElement>('choose-display');
  private readonly projectorButton = byId<HTMLButtonElement>('projector-window');
  private readonly projector: ProjectorWindow;
  private readonly presenter: Presenter;
  private readonly keepAwake = new KeepAwake();
  private quad: Quad = UNIT_SQUARE;

  constructor() {
    this.camera = new Camera(byId<HTMLVideoElement>('video'));
    this.editor = new CornerEditor(
      this.cameraFrame,
      this.camera.video,
      (quad) => this.onManualEdit(quad),
      (n) => this.onTapProgress(n),
    );
    this.presenter = new Presenter(this.outputFrame, (on) => {
      this.presentButton.textContent = on ? 'Exit full screen' : 'Present';
    });
    this.presentButton.addEventListener('click', () => void this.togglePresent());
    this.pauseButton.addEventListener('click', () => this.togglePause());
    this.projector = new ProjectorWindow(this.outputCanvas, (open) => {
      this.projectorButton.textContent = open ? 'Close projector window' : 'Projector window';
      if (!open && this.renderer) this.renderer.canvasSize = null;
    });
    // A second window only makes sense with a mouse and a second display.
    this.projectorButton.hidden =
      !ProjectorWindow.supported || !window.matchMedia('(pointer: fine)').matches;
    this.projectorButton.addEventListener('click', () => this.toggleProjectorWindow());
    this.chooseDisplayButton.hidden = !Presenter.canChooseDisplay;
    this.chooseDisplayButton.addEventListener('click', () => void this.chooseDisplay());
    this.lockButton.addEventListener('click', () => this.toggleLock());
    this.calibrateButton.addEventListener('click', () => this.toggleCalibration());
    this.readTextButton.addEventListener('click', () => void this.readText());
    if (isHandheld()) this.startLight();
    this.resolution.addEventListener('change', () => {
      if (this.camera.track) void this.startCamera(this.cameraSelect.value || undefined);
    });
    for (const toggle of [
      this.superResToggle,
      this.sharpenToggle,
      this.moireToggle,
      this.denoiseToggle,
    ]) {
      // The clean-up steps only run as part of Enhance.
      toggle.addEventListener('change', () => {
        if (toggle.checked) this.enhanceToggle.checked = true;
      });
    }
    // A step turned back on by hand gets a fresh chance to keep up.
    for (const toggle of [
      this.superResToggle,
      this.sharpenToggle,
      this.moireToggle,
      this.denoiseToggle,
      this.keepUpToggle,
    ]) {
      toggle.addEventListener('change', () => {
        this.speed.reset();
        if (toggle.checked) this.shed = this.shed.filter((s) => s !== this.stepName(toggle));
      });
    }
    this.sharpTextToggle.addEventListener('change', () => {
      if (this.sharpTextToggle.checked) void this.makeSharpText();
      else this.renderer?.setOverlay(null);
    });
    byId('close-text').addEventListener('click', () => this.textPanel.close());
    byId('copy-text').addEventListener('click', () => {
      void navigator.clipboard?.writeText(this.textOutput.value).catch(() => undefined);
    });
    this.aspectSelect.replaceChildren(
      ...[
        ['auto', 'Auto'],
        ['measured', 'As measured'],
        ...COMMON_RATIOS.map((r) => [String(r.value), r.label]),
      ].map(([value, label]) => {
        const opt = document.createElement('option');
        opt.value = value!;
        opt.textContent = label!;
        return opt;
      }),
    );
    this.tapButton.addEventListener('click', () => {
      if (this.editor.isTapping) {
        this.editor.cancelTapping();
        this.onTapProgress(-1);
      } else {
        this.editor.startTapping();
      }
    });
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
    // The browser can take the GPU away (driver reset, memory pressure, a
    // backgrounded tab). preventDefault asks for it back; once restored,
    // everything on the GPU is rebuilt and rendering resumes by itself.
    this.outputCanvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.stopRendering();
      this.setMessage('The graphics were reset. Restarting…');
      window.clearTimeout(this.contextTimer);
      this.contextTimer = window.setTimeout(() => {
        this.setMessage('The browser did not give the graphics back. Reload the page to continue.');
      }, 5000);
    });
    this.outputCanvas.addEventListener('webglcontextrestored', () => this.onContextRestored());
    const urlQuad = parseQuad(new URLSearchParams(location.search).get('corners'));
    if (urlQuad) {
      this.autoDetect.checked = false;
      this.manual = true;
      this.tracker.set(urlQuad);
      this.setQuad(urlQuad);
    } else {
      this.setQuad(UNIT_SQUARE);
    }
    this.autoDetect.addEventListener('change', () => {
      if (this.autoDetect.checked) {
        this.manual = false;
        this.tracker.reset();
      }
      this.updateDetectStatus();
    });
    document.addEventListener('keydown', (e) => this.onKey(e));
  }

  /** Rebuild the renderer on the restored context and carry on. */
  private onContextRestored(): void {
    window.clearTimeout(this.contextTimer);
    this.renderer = null;
    this.profiler = null;
    this.enhancer.reset();
    if (this.camera.track?.readyState !== 'live') {
      this.setMessage('');
      return;
    }
    this.startRendering();
    if (this.renderer) this.setMessage('');
    // The overlay lived on the old context.
    if (this.sharpTextToggle.checked) void this.makeSharpText();
  }

  /** Freeze the output on its current image, or go live again. */
  private togglePause(): void {
    this.paused = !this.paused;
    this.pauseButton.textContent = this.paused ? 'Resume' : 'Pause';
    this.pauseButton.setAttribute('aria-pressed', String(this.paused));
    this.pauseButton.classList.toggle('primary', this.paused);
    // Paused frames are not rendered: do not count them as falling behind.
    this.speed.reset();
    this.showInfo();
  }

  /** Shortcuts: F full screen, P/Space pause, L lock, D detection overlay, Esc cancel tapping. */
  private onKey(e: KeyboardEvent): void {
    const t = e.target;
    if (
      t instanceof HTMLInputElement ||
      t instanceof HTMLSelectElement ||
      t instanceof HTMLTextAreaElement
    ) {
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    switch (e.key.toLowerCase()) {
      case 'f':
        void this.togglePresent();
        break;
      case 'p':
      case ' ':
        if (e.key === ' ' && t instanceof HTMLButtonElement) return; // Space presses buttons
        e.preventDefault();
        this.togglePause();
        break;
      case 'l':
        this.toggleLock();
        break;
      case 'd':
        this.candidatesLayer.hidden = !this.candidatesLayer.hidden;
        break;
      case 'escape':
        // (Real full screen handles Esc itself; filling the window does not.)
        if (this.presenter.isPresenting) void this.presenter.exit();
        if (this.editor.isTapping) {
          this.editor.cancelTapping();
          this.onTapProgress(-1);
        }
        break;
    }
  }

  setQuad(quad: Quad): void {
    this.quad = quad;
    this.editor.setQuad(quad);
    this.outline.setAttribute('points', quad.map(([x, y]) => `${x},${y}`).join(' '));
    this.updateAspect();
  }

  /** Re-estimate the screen's shape from the corners (perspective-correct). */
  private updateAspect(): void {
    const v = this.camera.video;
    if (v.videoWidth === 0) return;
    const e = estimateAspect(
      toPixels(this.quad, v.videoWidth, v.videoHeight),
      v.videoWidth,
      v.videoHeight,
    );
    if (!e) return;
    this.measuredAspect = e.aspect;
    const auto = this.aspectSelect.querySelector<HTMLOptionElement>('option[value="auto"]');
    if (auto) {
      const snap = snapAspect(e.aspect);
      auto.textContent = `Auto (${snap.label ?? e.aspect.toFixed(2)})`;
    }
  }

  /** Output aspect ratio from the Shape menu. */
  private outputAspect(): number {
    const choice = this.aspectSelect.value;
    const m = this.measuredAspect;
    if (choice === 'auto') return snapAspect(m).value;
    if (choice === 'measured') return m;
    const ratio = Number(choice);
    if (!Number.isFinite(ratio) || ratio <= 0) return m;
    // Fixed ratios follow the measured orientation (a phone held upright).
    return m < 1 ? 1 / ratio : ratio;
  }

  /** Phones and tablets: a smaller picture and no enhancements, until asked. */
  private startLight(): void {
    this.resolution.value = '1920';
    for (const toggle of [
      this.enhanceToggle,
      this.superResToggle,
      this.sharpenToggle,
      this.moireToggle,
      this.denoiseToggle,
    ]) {
      toggle.checked = false;
    }
  }

  async startCamera(deviceId?: string): Promise<void> {
    this.setMessage('');
    this.startButton.disabled = true;
    try {
      this.camera.idealWidth = Number(this.resolution.value);
      const info = await this.camera.start(deviceId);
      this.startButton.textContent = 'Restart camera';
      await this.populateCameras();
      this.lockAuto.checked = false;
      this.updateTrackInfo(info);
      this.updateAspect();
      this.startRendering();
      byId('camera-hint').hidden = true;
      void this.keepAwake.enable();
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
    const profile = new URLSearchParams(location.search).get('profile');
    if (profile !== null && !this.profiler) {
      this.profiler = renderer.startProfiling(profile === 'finish');
      this.profileText = ` · profiling with ${this.profiler.method}`;
    }
    let lastAspect = 0;
    this.stopLoop = runFrameLoop(this.camera.video, (presented) => {
      if (this.paused) {
        // Do no work but keep the frozen image on screen (it must be redrawn
        // if the canvas is resized, e.g. on entering full screen).
        if (renderer.isContextLost) return;
        renderer.canvasSize = this.projector.pixelSize;
        renderer.presentLast();
        return;
      }
      if (this.autoDetect.checked) {
        this.detector ??= new DetectorClient((r) => this.onDetection(r));
        // While locked, detection only watches for the camera being bumped.
        this.detector.intervalMs = this.tracker.state === 'locked' ? 1000 : 200;
        this.detector.maybeDetect(this.camera.video, this.tracker.quad);
      }
      if (this.calibrating) this.calibrationStep();
      if (renderer.isContextLost) return;
      renderer.canvasSize = this.projector.pixelSize;
      const frame = { video: this.camera.video, quad: this.quad, aspect: this.outputAspect() };
      renderer.enhancement = {
        enabled: this.enhanceToggle.checked,
        denoise: this.denoiseToggle.checked,
        descreen: this.moireToggle.checked ? 1 : 0,
        sharpen: this.sharpenToggle.checked ? 0.5 : 0,
        superResolve: this.superResToggle.checked,
        color: this.enhancer.color,
        field: this.enhancer.field,
        calibration: this.enhancer.maps,
      };
      if (!renderer.render(frame)) return;
      this.updateStats(renderer);
      this.watchContent(renderer);
      // With a projector window the canvas has the projector's shape.
      const size = renderer.canvasSize;
      const shown = size ? size.width / size.height : renderer.aspect;
      if (shown !== lastAspect) {
        lastAspect = shown;
        this.outputFrame.style.setProperty('--ratio', String(shown));
      }
      const now = performance.now();
      this.fps.tick(now);
      if (this.profiler) {
        this.profiler.endFrame();
        if (now - this.lastProfile > 2000) {
          this.lastProfile = now;
          this.profileText = ` · ${this.profiler.report()}`;
        }
      }
      if (this.speed.frame(now, presented) && this.keepUpToggle.checked) this.shedStep();
      this.showInfo();
    });
  }

  /** The user dragged a handle or tapped corners: stop auto-detection. */
  private onManualEdit(quad: Quad): void {
    this.manual = true;
    this.autoDetect.checked = false;
    this.tracker.set(quad);
    this.quad = quad;
    this.outline.setAttribute('points', quad.map(([x, y]) => `${x},${y}`).join(' '));
    this.updateDetectStatus();
  }

  private onTapProgress(tapped: number): void {
    if (tapped < 0 || tapped >= 4) {
      this.tapButton.textContent = 'Tap corners';
      this.setMessage('');
    } else {
      this.tapButton.textContent = 'Cancel tapping';
      this.setMessage(`Tap the screen’s four corners in the camera view (${tapped} of 4).`);
    }
  }

  private onDetection(r: DetectResponse): void {
    this.candidatesLayer.replaceChildren(
      ...r.candidates.map((c) => {
        const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
        poly.setAttribute('points', c.quad.map(([x, y]) => `${x},${y}`).join(' '));
        return poly;
      }),
    );
    if (!this.autoDetect.checked) return;
    // The calibration patterns are half black: keep the corners fitted on
    // the white phase until they are measured.
    const stage = this.calibrating?.found?.stage;
    if (stage === 'lock' || stage === 'measure') return;
    const wasLocked = this.tracker.isLocked();
    const quad = this.tracker.update(r.quad, r.confidence, performance.now() / 1000);
    if (quad && quad !== this.quad) {
      // Locked corners only move when the camera or screen moved: a colour
      // calibration no longer applies.
      if (wasLocked && this.enhancer.calibrated && !this.calibrating) this.enhancer.reset();
      this.setQuad(quad);
    }
    if (!wasLocked && this.tracker.isLocked()) {
      this.refined = null;
      void this.refineCorners();
    }
    this.lastConfidence = r.confidence;
    this.updateDetectStatus();
  }

  /** Full screen, on the display chosen in the display menu if any. */
  private async togglePresent(): Promise<void> {
    if (this.presenter.isPresenting) {
      await this.presenter.exit();
      return;
    }
    const index = this.displaySelect.value === '' ? undefined : Number(this.displaySelect.value);
    try {
      const mode = await this.presenter.present(index);
      if (mode === 'window') {
        this.showPresentHint(
          Presenter.standalone
            ? 'Double-tap to come back.'
            : 'This browser can’t go full screen. For no browser bars, add CameraCable to the Home Screen (Share → Add to Home Screen) and open it from there. Double-tap to come back.',
        );
      }
    } catch (err) {
      this.setMessage(
        `Could not go full screen: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** A note over the output for a few seconds (the controls are hidden). */
  private showPresentHint(text: string): void {
    const hint = byId('present-hint');
    hint.textContent = text;
    hint.hidden = false;
    window.clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => (hint.hidden = true), 6000);
  }

  /**
   * Open or close the projector window: the output on another display (the
   * one chosen in the display menu, if any) while the controls stay here.
   */
  private toggleProjectorWindow(): void {
    if (this.projector.isOpen) {
      this.projector.close();
      return;
    }
    const index = this.displaySelect.value === '' ? undefined : Number(this.displaySelect.value);
    const bounds = index === undefined ? undefined : this.presenter.screenBounds(index);
    if (!this.projector.open(bounds)) {
      this.setMessage('The projector window was blocked. Allow pop-ups for this site.');
    }
  }

  /**
   * Ask for the list of displays (Window Management API, which prompts for
   * permission) and default to an external one. Kept separate from Present
   * because answering the prompt would use up the click that full screen
   * needs.
   */
  private async chooseDisplay(): Promise<void> {
    const displays = await this.presenter.displays();
    if (displays.length < 2) {
      this.setMessage(
        displays.length === 0
          ? 'Could not list displays (permission denied or not supported).'
          : 'Only one display is connected.',
      );
      return;
    }
    const pick = pickPresentationScreen(displays);
    this.displaySelect.replaceChildren(
      ...displays.map((d) => {
        const opt = document.createElement('option');
        opt.value = String(d.index);
        opt.textContent = d.label;
        opt.selected = d.index === pick;
        return opt;
      }),
    );
    showControl(this.displaySelect, true);
    this.chooseDisplayButton.hidden = true;
  }

  /** Once the corners lock, refine them to sub-pixel accuracy at full resolution. */
  private async refineCorners(): Promise<void> {
    const before = this.tracker.quad;
    if (!this.detector || !before) return;
    const r = await this.detector.refine(this.camera.video, before);
    // Ignore the result if the corners changed while refining.
    if (!r?.quad || this.tracker.quad !== before || !this.tracker.isLocked()) return;
    this.tracker.refine(r.quad);
    this.setQuad(r.quad);
    this.refined = r.residual;
    this.updateDetectStatus();
  }

  /**
   * Look for the shared screen showing the calibration page (calibrate.html),
   * which cycles through white and patterns (src/calibration/patterns.ts):
   * the region that changes is the screen, whatever else in view is bright.
   * Then lock the camera and measure the patterns (issues #28 to #32).
   */
  private toggleCalibration(): void {
    if (this.calibrating) {
      this.endCalibration('');
      return;
    }
    if (!this.stopLoop) {
      this.setMessage('Start the camera first.');
      return;
    }
    if (this.paused) this.togglePause(); // calibration needs live frames
    this.calibrating = {
      calibration: new Calibration(),
      canvas: document.createElement('canvas'),
      lastFrame: 0,
      lockedByUs: false,
      locked: false,
      found: null,
      measuring: null,
    };
    this.calibrateButton.textContent = 'Cancel calibration';
    const url = new URL('calibrate.html', location.href).href;
    this.setMessage(`On the screen you are sharing, open ${url} and press Start.`);
  }

  private endCalibration(message: string, measured = false): void {
    const c = this.calibrating;
    if (c?.lockedByUs && !measured) {
      // Give the camera back its automatic exposure.
      this.lockAuto.checked = false;
      void this.camera.setAutoLocked(false);
    }
    this.calibrating = null;
    this.calibrateButton.textContent = 'Calibrate';
    this.setMessage(message);
  }

  /** One calibration frame, about ten times a second (from the frame loop). */
  private calibrationStep(): void {
    const c = this.calibrating!;
    const now = performance.now();
    if (now - c.lastFrame < 100) return;
    c.lastFrame = now;
    const frame = grabFrame(c.canvas, this.camera.video, DETECT_WIDTH_PX);
    if (!frame) return;
    const gray = rgbaToGray(new Uint8Array(frame.rgba), frame.width, frame.height);
    const f = c.found;
    if (f) {
      const white = isWhitePhase(gray, f.quad, f.bright);
      // No frame looked like the white pattern for two cycles: carry on with
      // the corners as found rather than wait for ever.
      const giveUp = f.stage === 'refine' && now - f.since > 2 * CYCLE_S * 1000;
      if (f.stage === 'refine' && (white || giveUp)) {
        // Refine the corners on a frame where the screen is white.
        f.stage = 'refining';
        // Refining on a patterned frame would pull the edges to the patterns.
        const refined = white ? ((this.refined = null), this.refineCorners()) : Promise.resolve();
        void refined.finally(() => {
          f.stage = 'lock';
          void this.lockForCalibration(c).then(() => {
            if (this.calibrating !== c) return;
            f.stage = 'measure';
            f.since = performance.now();
            this.setMessage('Found the screen. Measuring its patterns…');
          });
        });
      } else if (f.stage === 'measure' && !c.measuring) {
        // Let a just-locked camera settle before measuring.
        if (now - f.since > (c.lockedByUs ? 600 : 0)) {
          c.measuring = {
            tpl: [],
            width: 0,
            height: 0,
            samples: [],
            last: null,
            sharp: null,
            start: now,
          };
        }
      }
      return;
    }
    const step = c.calibration.add(gray, now / 1000);
    if (step.kind === 'timeout') {
      this.endCalibration(
        'No blinking screen found. Is the calibration page running and in view of the camera?',
      );
    } else if (step.kind === 'found') {
      const quad = step.quad.map(([x, y]) => [
        x / frame.width,
        y / frame.height,
      ]) as unknown as Quad;
      this.manual = false;
      this.autoDetect.checked = true;
      this.detector ??= new DetectorClient((r) => this.onDetection(r));
      this.tracker.set(quad);
      this.setQuad(quad);
      this.updateDetectStatus();
      c.found = {
        quad: step.quad,
        bright: brightestMean(c.calibration, step.quad),
        stage: 'refine',
        since: now,
      };
      this.enhancer.reset();
      this.setMessage('Found the screen. Fitting its edges…');
    }
  }

  /**
   * Lock exposure, focus and white balance for the measurement (issue #29),
   * so every pattern is seen with the same camera settings. Leaves a lock
   * the user set alone; without lock support, measures anyway.
   */
  private async lockForCalibration(c: NonNullable<App['calibrating']>): Promise<void> {
    if (this.lockAuto.checked) {
      c.locked = true;
      return;
    }
    if (this.lockAuto.closest('[hidden]')) return;
    const ok = await this.camera.setAutoLocked(true);
    if (!ok || this.calibrating !== c) {
      if (ok) void this.camera.setAutoLocked(false);
      return;
    }
    this.lockAuto.checked = true;
    c.locked = true;
    c.lockedByUs = true;
  }

  /** Sort one statistics image into its calibration phase. */
  private calibrationSample(
    c: NonNullable<App['calibrating']>,
    renderer: Renderer,
    stats: Stats,
  ): void {
    const m = c.measuring!;
    const now = performance.now();
    if (stats.width !== m.width || stats.height !== m.height) {
      // (Re)start at this size.
      m.tpl = templates(stats.width, stats.height, renderer.aspect);
      m.width = stats.width;
      m.height = stats.height;
      m.samples = Array.from({ length: PHASE_COUNT }, () => []);
      m.last = null;
      m.start = now;
    }
    const img = rgbaToLinear(stats.rgba, stats.width, stats.height);
    const phase = classify(img, m.tpl);
    // Two in a row: the camera is not caught between two patterns.
    if (phase !== null && phase === m.last) {
      const list = m.samples[phase]!;
      if (list.length < 8) list.push(img);
      if (phase === PHASE_COUNT - 1 && !m.sharp) m.sharp = outputGray(renderer);
    }
    m.last = phase;
    const complete = m.samples.every((s) => s.length >= 2) && m.sharp !== null;
    if (complete || now - m.start > 2.5 * CYCLE_S * 1000) this.finishCalibration(c, renderer);
  }

  private finishCalibration(c: NonNullable<App['calibrating']>, renderer: Renderer): void {
    const m = c.measuring!;
    const result = buildCalibration(m.samples, renderer.aspect, m.sharp ?? undefined);
    if (!result) {
      this.endCalibration(
        'Calibrated: corners locked. The patterns could not be measured: is the page full screen and the whole screen in view?',
      );
      return;
    }
    this.enhancer.setCalibration(result, c.locked);
    this.enhanceToggle.checked = true; // it applies the calibration
    if (result.blur !== null && m.sharp) {
      this.cameraBlur = { sigma: result.blur, width: m.sharp.width };
    }
    const parts = ['brightness and colour across the screen'];
    if (result.curve) parts.push('tone curve');
    if (result.matrix) parts.push('colours');
    if (result.blur !== null) parts.push(`camera blur (${result.blur.toFixed(1)} px)`);
    const lock = c.locked
      ? ''
      : ' The camera could not be locked, so brightness changes will make it less accurate.';
    this.endCalibration(`Calibrated: corners locked; measured ${parts.join(', ')}.${lock}`, true);
  }

  /**
   * Recognize the text on the straightened screen (Tesseract.js, loaded on
   * first use) and show it, ready to copy.
   */
  private async readText(): Promise<void> {
    const frame = this.renderer?.readOutput();
    if (!frame) {
      this.setMessage('Start the camera first.');
      return;
    }
    const canvas = toCanvas(frame);
    this.readTextButton.disabled = true;
    this.setMessage('Reading text… (the first time loads about 3 MB)');
    try {
      const r = await this.textReader.read(canvas);
      this.textOutput.value = r.text;
      byId('text-confidence').textContent = r.text
        ? `confidence ${Math.round(r.confidence * 100)}%`
        : 'no text found';
      if (!this.textPanel.open) this.textPanel.showModal();
      this.setMessage('');
    } catch (err) {
      this.setMessage(`Could not read text: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.readTextButton.disabled = false;
    }
  }

  /**
   * Recognize the text on the screen and redraw each legible line crisply
   * over the camera image, in the installed font that best matches it.
   */
  private async makeSharpText(): Promise<void> {
    const renderer = this.renderer;
    const frame = renderer?.readOutput();
    const thumb = renderer?.readStats();
    if (!renderer || !frame || !thumb) {
      this.setMessage('Start the camera first.');
      this.sharpTextToggle.checked = false;
      return;
    }
    if (this.sharpTextBusy) return;
    this.sharpTextBusy = true;
    this.contentWatcher.reset(thumb.rgba);
    this.setMessage(
      this.textReader.loaded ? 'Finding text…' : 'Finding text… (the first time loads about 3 MB)',
    );
    try {
      const page = await this.textReader.readLayout(toCanvas(frame));
      const blur = this.cameraBlur;
      const blurs = blur ? blursAround((blur.sigma * frame.width) / blur.width) : MATCH_BLURS;
      const lines = await styleLines(
        frame,
        linesFromOcr(page, frame.width, frame.height),
        undefined,
        blurs,
      );
      if (!this.sharpTextToggle.checked || this.renderer !== renderer) return;
      // The screen changed while reading: this text is stale, read again.
      const now = renderer.readStats();
      if (now && thumbDifference(now.rgba, thumb.rgba) >= CONTENT_CHANGE) {
        renderer.setOverlay(null);
        this.sharpTextBusy = false;
        void this.makeSharpText();
        return;
      }
      renderer.setOverlay(lines.length ? (ctx, w, h) => drawSharpText(ctx, lines, w, h) : null);
      this.setMessage(
        lines.length
          ? `Sharp text: ${lines.length} line${lines.length > 1 ? 's' : ''} redrawn in ${fontSummary(lines)}.`
          : 'Sharp text: no clear text found.',
      );
    } catch (err) {
      this.setMessage(`Could not read text: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.sharpTextBusy = false;
    }
  }

  /** With sharp text on: drop it when the content changes, redo it once it holds still. */
  private watchContent(renderer: Renderer): void {
    const now = performance.now();
    if (!this.sharpTextToggle.checked || this.sharpTextBusy || now - this.lastContentCheck < 500) {
      return;
    }
    this.lastContentCheck = now;
    const thumb = renderer.readStats();
    if (!thumb) return;
    const state = this.contentWatcher.update(thumb.rgba);
    if (state === 'changing') {
      renderer.setOverlay(null);
      this.setMessage('Screen changed: sharp text off until it holds still.');
    } else if (state === 'settled') {
      void this.makeSharpText();
    }
  }

  private toggleLock(): void {
    if (this.tracker.state === 'locked') {
      this.tracker.unlock();
      this.enhancer.reset();
      if (!this.autoDetect.checked) {
        this.autoDetect.checked = true;
        this.manual = false;
      }
    } else {
      this.tracker.set(this.quad);
    }
    this.updateDetectStatus();
  }

  private updateDetectStatus(): void {
    const state = this.tracker.state;
    this.lockButton.textContent = state === 'locked' ? 'Unlock corners' : 'Lock corners';
    if (!this.autoDetect.checked) {
      this.detectStatus.textContent = this.manual ? '· corners set by hand' : '';
      this.detectStatus.className = 'status';
    } else if (state === 'locked') {
      this.detectStatus.textContent =
        this.refined !== null
          ? `· screen locked, edges fitted to ${this.refined.toFixed(1)} px`
          : '· screen locked';
      this.detectStatus.className = 'status found';
    } else if (state === 'tracking') {
      this.detectStatus.textContent = `· screen found (${Math.round(this.lastConfidence * 100)}%)`;
      this.detectStatus.className = 'status found';
    } else {
      this.detectStatus.textContent = '· looking for a screen…';
      this.detectStatus.className = 'status searching';
    }
  }

  /**
   * Twice a second, re-estimate the colour correction from the output. The
   * readback is asynchronous: statistics requested now arrive a frame or
   * two later, so the render loop never waits for the GPU.
   */
  private updateStats(renderer: Renderer): void {
    const stats = renderer.takeStats();
    const c = this.calibrating;
    if (c?.measuring) {
      // Measuring the calibration: every statistics image counts.
      if (stats) this.calibrationSample(c, renderer, stats);
      renderer.requestStats();
      return;
    }
    if (stats && this.enhanceToggle.checked) this.enhancer.update(stats);
    const now = performance.now();
    if (!this.enhanceToggle.checked || now - this.lastStats < 500) return;
    if (renderer.requestStats()) this.lastStats = now;
  }

  /**
   * Rendering falls behind the camera: turn off the next enhancement step,
   * costliest first (measured with `?profile`): super-resolution (several
   * passes, little gain on real photos), moiré reduction (25 taps, twice),
   * denoising, and last sharpening, which is one cheap pass.
   */
  private shedStep(): void {
    if (!this.enhanceToggle.checked) return;
    const step = [
      this.superResToggle,
      this.moireToggle,
      this.denoiseToggle,
      this.sharpenToggle,
    ].find((toggle) => toggle.checked);
    if (!step) return;
    step.checked = false;
    this.shed.push(this.stepName(step));
  }

  private stepName(toggle: HTMLInputElement): string {
    if (toggle === this.superResToggle) return 'super-resolution';
    if (toggle === this.sharpenToggle) return 'sharpening';
    if (toggle === this.moireToggle) return 'moiré reduction';
    return 'denoising';
  }

  private stopRendering(): void {
    this.stopLoop?.();
    this.stopLoop = null;
  }

  private showInfo(): void {
    if (this.paused) {
      this.info.textContent = `${this.trackText} · paused`;
      return;
    }
    const fps = this.fps.rate;
    const sr = this.renderer?.superResolved ? ' · super-resolved ×2' : '';
    const shed = this.shed.length ? ` · to keep up, turned off ${this.shed.join(', ')}` : '';
    this.info.textContent = `${this.trackText}${fps ? ` · rendering ${Math.round(fps)} fps` : ''}${sr}${shed}${this.profileText}`;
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
    this.enhancer.setLocked(this.lockAuto.checked);
    const ok = await this.camera.setAutoLocked(this.lockAuto.checked);
    if (!ok) {
      this.lockAuto.checked = false;
      this.enhancer.setLocked(false);
      this.setMessage('This camera doesn’t allow locking exposure and focus.');
    }
  }

  private updateTrackInfo(info: TrackInfo): void {
    if (info.width && info.height) {
      this.cameraFrame.style.setProperty('--ratio', `${info.width} / ${info.height}`);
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

/** Thumbnail difference that counts as new screen content (see ChangeWatcher). */
const CONTENT_CHANGE = 0.04;

/** RGBA pixels (row 0 at the top) on a 2D canvas, for text recognition. */
function toCanvas(frame: { width: number; height: number; rgba: Uint8Array }): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = frame.width;
  canvas.height = frame.height;
  const pixels = new ImageData(new Uint8ClampedArray(frame.rgba), frame.width, frame.height);
  canvas.getContext('2d')!.putImageData(pixels, 0, 0);
  return canvas;
}

/** The fonts used, most lines first, e.g. "Georgia (bold) and Arial". */
function fontSummary(lines: StyledLine[]): string {
  const counts = new Map<string, number>();
  for (const l of lines) {
    const name = (l.family.match(/"([^"]+)"/)?.[1] ?? l.family) + (l.weight === 700 ? ' bold' : '');
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const names = [...counts].sort((a, b) => b[1] - a[1]).map(([n]) => n);
  return names.length > 2 ? `${names.slice(0, 2).join(', ')} and others` : names.join(' and ');
}

/** Linear luma of the renderer's last output, for measuring blur. */
function outputGray(
  renderer: Renderer,
): { gray: Float32Array; width: number; height: number } | null {
  const out = renderer.readOutput();
  if (!out) return null;
  const img = rgbaToLinear(out.rgba, out.width, out.height);
  const gray = new Float32Array(out.width * out.height);
  for (let p = 0; p < gray.length; p++) {
    gray[p] = luma(img.data[3 * p]!, img.data[3 * p + 1]!, img.data[3 * p + 2]!);
  }
  return { gray, width: out.width, height: out.height };
}
