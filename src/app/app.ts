import { Camera, type TrackInfo } from '../capture/camera';
import { UNIT_SQUARE, type Quad } from '../geometry/homography';
import { COMMON_RATIOS, estimateAspect, snapAspect } from '../geometry/aspect';
import { parseQuad, toPixels } from '../geometry/quad';
import {
  CalibrationSession,
  type CalibrationOutcome,
  type SharpImage,
} from '../calibration/session';
import { DetectorClient, grabFrame } from '../detect/client';
import { DETECT_WIDTH_PX } from '../detect/constants';
import { rgbaToGray } from '../detect/image';
import type { DetectResponse } from '../detect/protocol';
import { Renderer, type Frame, type OverlayDrawer } from '../gl/renderer';
import type { Stats } from '../quality/enhancer';
import { TextReader } from '../ocr/reader';
import { drawSharpText } from '../sharp-text/fonts';
import { CONTENT_CHANGE, ChangeWatcher, thumbDifference } from '../sharp-text/change';
import { linesFromOcr, type StyledLine } from '../sharp-text/layout';
import { styleLines } from '../sharp-text/sharp-text';
import { MATCH_BLURS, blursAround } from '../sharp-text/match';
import { Tracker, meanCornerDistance } from '../track/tracker';
import { isHandheld } from '../platform/device';
import { KeepAwake } from '../platform/wake-lock';
import { Enhancer } from '../quality/enhancer';
import {
  CrashMark,
  browserStore,
  defaultSettings,
  lighter,
  loadSettings,
  saveSettings,
  type Settings,
} from './settings';
import { SpeedGovernor } from './speed';
import type { Profiler } from '../gl/profiler';
import { CornerEditor } from '../ui/corner-editor';
import { CalibrationCard } from '../ui/calibration-card';
import { copyText } from '../ui/copy';
import { Presenter, pickPresentationScreen } from '../ui/presenter';
import { ProjectorWindow } from '../ui/projector-window';
import { byId, setLabel, showControl } from './dom';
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
  private readonly cameraMenu = byId<HTMLButtonElement>('camera-more');
  private readonly cameraList = byId<HTMLFieldSetElement>('camera-list');
  private readonly adjustToggle = byId<HTMLButtonElement>('adjust-toggle');
  private readonly outputStatus = byId<HTMLSpanElement>('output-status');
  private readonly calibrationCard = new CalibrationCard(
    new URL('calibrate.html', location.href).href,
  );
  private readonly resolution = byId<HTMLSelectElement>('resolution');
  private readonly frameRate = byId<HTMLSelectElement>('frame-rate');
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
  private readonly detectAnnounce = byId<HTMLSpanElement>('detect-announce');
  private readonly candidatesLayer = byId<SVGGElement & HTMLElement>('candidates');
  private readonly tapButton = byId<HTMLButtonElement>('tap-corners');
  private readonly editor: CornerEditor;
  private manual = false;
  private detector: DetectorClient | null = null;
  private readonly calibrateButton = byId<HTMLButtonElement>('calibrate');
  private readonly readTextButton = byId<HTMLButtonElement>('read-text');
  private readonly textPanel = byId<HTMLDialogElement>('text-panel');
  private readonly textOutput = byId<HTMLTextAreaElement>('text-output');
  private readonly textReader = new TextReader(isHandheld() ? 15_000 : 60_000);
  /** The calibration under way, if any. */
  private session: CalibrationSession | null = null;
  private readonly sessionCanvas = document.createElement('canvas');
  private lastSessionFrame = 0;
  /** Where the screen was when it was calibrated. */
  private calibratedQuad: Quad | null = null;
  /** Camera blur from the last calibration, σ in pixels of a plain image `width` wide. */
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
  /** When the technical line was last updated. */
  private lastInfo = 0;
  /** What keeping up with the camera turned off, for the info line. */
  private shed: string[] = [];
  private readonly sharpTextToggle = byId<HTMLInputElement>('sharp-text');
  /** Notices slide changes, to drop sharp text and redo it on the new content. */
  private readonly contentWatcher = new ChangeWatcher(CONTENT_CHANGE);
  private sharpTextBusy = false;
  /** Sharp text should be made from the next good full-detail frame. */
  private sharpTextWanted = false;
  /** The sharp text shown, kept here so a new renderer can show it too. */
  private overlay: OverlayDrawer | null = null;
  /** Callers of `fullDetail` waiting for a full-detail frame. */
  private detailWaiters: (() => void)[] = [];
  private readonly crashMark = new CrashMark(browserStore());
  private readonly enhancer = new Enhancer();
  private lastStats = 0;
  private lastContentCheck = 0;
  private readonly aspectSelect = byId<HTMLSelectElement>('aspect-select');
  /** Measured width / height of the screen (before snapping). */
  private measuredAspect = 16 / 9;
  /** Edge-fit residual of the last refinement (pixels), if any. */
  private refined: number | null = null;
  private readonly presentButton = byId<HTMLButtonElement>('present');
  private readonly pauseButton = byId<HTMLButtonElement>('pause');
  /** Frozen: the output keeps showing its last image. */
  private paused = false;
  /** The frozen image, in case the graphics are lost while paused. */
  private frozen: { width: number; height: number; rgba: Uint8Array; aspect: number } | null = null;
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
      setLabel(this.presentButton, on ? 'Exit full screen' : 'Present');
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
    byId('present-more').hidden = this.projectorButton.hidden && this.chooseDisplayButton.hidden;
    this.adjustToggle.addEventListener('click', () =>
      this.showAdjust(this.adjustToggle.getAttribute('aria-expanded') !== 'true'),
    );
    byId('dismiss').addEventListener('click', () => {
      if (this.editor.isTapping) this.editor.cancelTapping();
      this.onTapProgress(-1); // (also clears the message)
    });
    this.lockButton.addEventListener('click', () => this.toggleLock());
    this.calibrateButton.addEventListener('click', () => this.toggleCalibration());
    this.readTextButton.addEventListener('click', () => void this.readText());
    this.restoreSettings();
    for (const select of [this.resolution, this.frameRate]) {
      select.addEventListener('change', () => {
        // (Also while it is still starting with the previous choice.)
        if (this.camera.active) void this.startCamera();
      });
    }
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
        const name = this.stepName(toggle);
        if (toggle.checked) this.shed = this.shed.filter((s) => s !== name);
      });
    }
    this.sharpTextToggle.addEventListener('change', () => {
      const on = this.sharpTextToggle.checked;
      if (on && !this.stopLoop) {
        this.setMessage('Start the camera first.', 'error');
        this.sharpTextToggle.checked = false;
        return;
      }
      this.sharpTextWanted = on;
      if (!on) this.setOverlay(null);
      // (While paused there are no new frames to wait for.)
      else if (this.paused && this.renderer && !this.sharpTextBusy) {
        void this.makeSharpText(this.renderer);
      }
    });
    for (const control of [
      this.enhanceToggle,
      this.superResToggle,
      this.sharpenToggle,
      this.moireToggle,
      this.denoiseToggle,
      this.keepUpToggle,
      this.resolution,
      this.frameRate,
    ]) {
      control.addEventListener('change', () => saveSettings(browserStore(), this.settings()));
    }
    this.camera.onEnded = () => {
      this.crashMark.stop();
      this.session?.cancel();
      this.setLive(false);
      this.setMessage(
        'The camera stopped: it was unplugged, or another app took it. Start the camera again.',
        'error',
      );
    };
    document.addEventListener('visibilitychange', () => {
      // Frames missed in the background do not mean the page is too slow,
      // and a page discarded there did not crash.
      this.speed.reset();
      if (document.hidden) this.crashMark.stop();
    });
    window.addEventListener('pagehide', () => this.crashMark.stop());
    window.setInterval(() => {
      if (this.stopLoop && !document.hidden) this.crashMark.beat(Date.now());
    }, 5000);
    byId('close-text').addEventListener('click', () => this.textPanel.close());
    byId('copy-text').addEventListener('click', () => {
      void copyText(this.textOutput.value);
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
        this.showAdjust(false); // make room for the camera view
        this.editor.startTapping();
      }
    });
    this.startButton.addEventListener('click', () => void this.startCamera());
    const closeMenu = () => byId('camera-pop').hidePopover?.();
    byId('restart').addEventListener('click', () => {
      closeMenu();
      void this.startCamera();
    });
    this.cameraList.addEventListener('change', (e) => {
      closeMenu();
      void this.startCamera((e.target as HTMLInputElement).value);
    });
    // With permission from an earlier visit, the camera can be chosen first.
    void this.populateCameras().catch(() => undefined);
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
        this.setMessage(
          'The browser did not give the graphics back. Reload the page to continue.',
          'error',
        );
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
      if (this.session) {
        this.session.cancel();
        this.setMessage('Calibration cancelled: automatic detection was switched.');
      }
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
    this.setMessage('');
    if (this.camera.track?.readyState !== 'live') return;
    // The calibration and the text overlay are kept in ordinary memory, so
    // the new renderer can use them; only what was on the GPU is lost.
    this.startRendering();
    const renderer = this.renderer as Renderer | null;
    if (!renderer) return;
    renderer.setOverlay(this.overlay);
    // While paused, show the frozen image again, never a live one: the
    // presenter may be hiding something.
    if (this.paused && this.frozen) {
      renderer.setOutput(this.frozen, this.frozen.aspect);
      renderer.presentLast();
    }
    if (this.sharpTextBusy) this.sharpTextWanted = true;
  }

  /** Let those waiting for a full-detail frame go on with what there is. */
  private flushDetailWaiters(): void {
    for (const done of this.detailWaiters.splice(0)) done();
  }

  /** Freeze the output on its current image, or go live again. */
  private togglePause(): void {
    if (this.session) {
      this.session.cancel();
      this.setMessage('Calibration cancelled: it needs live pictures. Press Calibrate to retry.');
    }
    this.paused = !this.paused;
    const renderer = this.renderer;
    if (this.paused && renderer && this.stopLoop && !renderer.isContextLost) {
      // Freeze at full detail: the frozen image may be shown larger later.
      renderer.fullDetail = true;
      renderer.render(this.frame());
      const image = renderer.readOutput();
      this.frozen = image && { ...image, aspect: renderer.aspect };
    } else {
      this.frozen = null;
    }
    this.flushDetailWaiters();
    setLabel(this.pauseButton, this.paused ? 'Resume' : 'Pause', this.paused ? 'play' : 'pause');
    this.pauseButton.setAttribute('aria-pressed', String(this.paused));
    this.pauseButton.classList.toggle('primary', this.paused);
    // Paused frames are not rendered: do not count them as falling behind.
    this.speed.reset();
    // Sightings from before the pause say nothing about where the screen is now.
    this.tracker.forgetMoves();
    this.showInfo();
  }

  private frame(): Frame {
    return { video: this.camera.video, quad: this.quad, aspect: this.outputAspect() };
  }

  private settings(): Settings {
    return {
      enhance: this.enhanceToggle.checked,
      moire: this.moireToggle.checked,
      denoise: this.denoiseToggle.checked,
      sharpen: this.sharpenToggle.checked,
      superRes: this.superResToggle.checked,
      keepUp: this.keepUpToggle.checked,
      resolution: this.resolution.value,
      frameRate: this.frameRate.value,
    };
  }

  /** Last visit's choices, or something lighter if they crashed the page. */
  private restoreSettings(): void {
    let s = loadSettings(browserStore(), defaultSettings(isHandheld()));
    const less = this.crashMark.crashed(Date.now()) ? lighter(s) : null;
    if (less) {
      s = less;
      saveSettings(browserStore(), s);
      this.setMessage(
        'The page was reloaded while running, probably because this device ran out of memory. ' +
          'It now starts with less: check Image and Resolution.',
      );
    }
    this.enhanceToggle.checked = s.enhance;
    this.moireToggle.checked = s.moire;
    this.denoiseToggle.checked = s.denoise;
    this.sharpenToggle.checked = s.sharpen;
    this.superResToggle.checked = s.superRes;
    this.keepUpToggle.checked = s.keepUp;
    this.resolution.value = s.resolution;
    this.frameRate.value = s.frameRate;
  }

  /** Shortcuts: F full screen, P/Space pause, L lock, D detection overlay, Esc cancel tapping. */
  private onKey(e: KeyboardEvent): void {
    const t = e.target;
    if (this.textPanel.open || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== 'Escape') {
      // Leave typing to text fields and menus, and Space to what it presses.
      if (t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement) return;
      const presses = t instanceof HTMLButtonElement || t instanceof HTMLInputElement;
      if (e.key === ' ' && presses) return;
    }
    switch (e.key.toLowerCase()) {
      case 'f':
        void this.togglePresent();
        break;
      case 'p':
      case ' ':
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
    this.checkCalibration();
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

  async startCamera(deviceId?: string): Promise<void> {
    this.setMessage('');
    this.startButton.disabled = true;
    // Another camera, or the same one readjusting: measure again.
    this.dropCalibration();
    try {
      this.camera.idealWidth = Number(this.resolution.value);
      this.camera.idealFps = Number(this.frameRate.value);
      const info = await this.camera.start(deviceId);
      if (!info) return; // a newer start took over
      this.setLive(true);
      await this.populateCameras();
      this.lockAuto.checked = false;
      this.updateTrackInfo(info);
      this.updateAspect();
      this.startRendering();
      byId('camera-hint').hidden = true;
      byId('output-hint').hidden = true;
      void this.keepAwake.enable();
    } catch (err) {
      this.crashMark.stop();
      this.stopRendering();
      this.setLive(false);
      this.setMessage(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      this.startButton.disabled = false;
    }
  }

  /** Before the camera runs, starting it is the main thing to do; afterwards, presenting. */
  private setLive(live: boolean): void {
    this.startButton.hidden = live;
    this.cameraMenu.classList.toggle('live', live);
    if (live) this.cameraMenu.hidden = false;
    this.presentButton.classList.toggle('primary', live);
    // Once enabled they stay so: a frozen or last image can still be shown.
    if (!live) return;
    for (const b of [this.calibrateButton, this.pauseButton, this.presentButton])
      b.disabled = false;
  }

  private showAdjust(open: boolean): void {
    byId('adjust').hidden = !open;
    this.adjustToggle.setAttribute('aria-expanded', String(open));
  }

  private startRendering(): void {
    this.stopRendering();
    try {
      this.renderer ??= new Renderer(this.outputCanvas);
    } catch (err) {
      this.setMessage(err instanceof Error ? err.message : String(err), 'error');
      return;
    }
    this.crashMark.beat(Date.now());
    const renderer = this.renderer;
    const profile = new URLSearchParams(location.search).get('profile');
    if (profile !== null && !this.profiler) {
      this.profiler = renderer.startProfiling(profile === 'finish');
      this.profileText = ` · profiling with ${this.profiler.method}`;
    }
    let lastAspect = 0;
    const onFrame = (presented?: number) => {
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
      if (this.session) this.feedSession(this.session);
      if (renderer.isContextLost) return;
      renderer.canvasSize = this.projector.pixelSize;
      renderer.fullDetail =
        this.sharpTextToggle.checked ||
        this.detailWaiters.length > 0 ||
        this.session?.measuring === true;
      renderer.enhancement = {
        enabled: this.enhanceToggle.checked,
        denoise: this.denoiseToggle.checked,
        descreen: this.moireToggle.checked ? 1 : 0,
        sharpen: this.sharpenToggle.checked ? 0.5 : 0,
        superResolve: this.superResToggle.checked,
        color: this.enhancer.color,
        field: this.enhancer.field,
        calibration: this.enhancer.activeMaps,
      };
      if (!renderer.render(this.frame())) return;
      this.updateStats(renderer);
      if (renderer.detailFrames >= DETAIL_FRAMES) {
        this.flushDetailWaiters();
        if (this.sharpTextWanted && !this.sharpTextBusy) void this.makeSharpText(renderer);
      }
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
          this.profileText = ` · camera copy ${renderer.copyMs.toFixed(1)} ms · ${this.profiler.report()}`;
        }
      }
      // Reading text and calibrating slow things down for a while; that is
      // no reason to give up an enhancement.
      if (this.session || this.sharpTextBusy || this.detailWaiters.length > 0) this.speed.reset();
      else if (this.speed.frame(now, presented) && this.keepUpToggle.checked) this.shedStep();
      // (Changing text makes the browser lay out the page again.)
      if (now - this.lastInfo >= 250) {
        this.lastInfo = now;
        this.showInfo();
      }
    };
    this.stopLoop = runFrameLoop(this.camera.video, onFrame, (err) => {
      this.setMessage(
        `Drawing the picture keeps failing (${err instanceof Error ? err.message : String(err)}). Try a smaller Resolution, or reload the page.`,
        'error',
      );
    });
  }

  /** The user dragged a handle or tapped corners: stop auto-detection. */
  private onManualEdit(quad: Quad): void {
    if (this.session) {
      this.session.cancel();
      this.setMessage('Calibration cancelled: the corners were moved by hand.');
    }
    this.manual = true;
    this.autoDetect.checked = false;
    this.tracker.set(quad);
    this.refined = null;
    this.quad = quad;
    this.outline.setAttribute('points', quad.map(([x, y]) => `${x},${y}`).join(' '));
    this.updateAspect();
    this.checkCalibration();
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
    // A result from just before pausing, or while a calibration holds the
    // corners (its half-black patterns mislead the detector).
    if (!this.autoDetect.checked || this.paused || this.session?.holdsCorners) return;
    const wasLocked = this.tracker.isLocked();
    const quad = this.tracker.update(r.quad, r.confidence, performance.now() / 1000);
    if (quad && quad !== this.quad) this.setQuad(quad);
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
            : Presenter.canFullscreen
              ? 'The browser refused full screen, so the output fills the window. Double-tap or press Esc to come back.'
              : 'This browser can’t go full screen. For no browser bars, add CameraCable to the Home Screen (Share → Add to Home Screen) and open it from there. Double-tap to come back.',
        );
      }
    } catch (err) {
      this.setMessage(
        `Could not go full screen: ${err instanceof Error ? err.message : String(err)}`,
        'error',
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
      this.setMessage('The projector window was blocked. Allow pop-ups for this site.', 'error');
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
   * Calibrate with the page `calibrate.html` on the shared screen, which
   * cycles through white and patterns (src/calibration/patterns.ts): the
   * region that changes is the screen, whatever else in view is bright.
   * `CalibrationSession` runs the stages; this connects it to the page.
   */
  private toggleCalibration(): void {
    if (this.session) {
      this.session.cancel();
      this.setMessage('');
      return;
    }
    if (!this.stopLoop) {
      this.setMessage('Start the camera first.', 'error');
      return;
    }
    if (this.paused) this.togglePause(); // calibration needs live frames
    this.session = new CalibrationSession({
      setCorners: (quad) => {
        this.manual = false;
        this.autoDetect.checked = true;
        this.refined = null;
        this.dropCalibration(false);
        this.tracker.set(quad);
        this.setQuad(quad);
        this.updateDetectStatus();
      },
      refineCorners: () => this.refineCorners(),
      corners: () => this.quad,
      lockCamera: () => this.lockForCalibration(),
      releaseCamera: () => {
        this.lockAuto.checked = false;
        void this.camera.setAutoLocked(false);
      },
      readSharp: () => plainGray(this.renderer),
      report: (text) => {
        this.calibrationCard.show(false); // the page was found
        this.setMessage(text);
      },
      finish: (outcome) => this.onCalibrated(outcome),
    });
    setLabel(this.calibrateButton, 'Cancel');
    this.setMessage('');
    this.calibrationCard.show(true);
  }

  /** A detection-size frame for the calibration, about ten times a second. */
  private feedSession(session: CalibrationSession): void {
    const now = performance.now();
    if (session.measuring || now - this.lastSessionFrame < 100) return;
    this.lastSessionFrame = now;
    const frame = grabFrame(this.sessionCanvas, this.camera.video, DETECT_WIDTH_PX);
    if (!frame) return;
    const gray = rgbaToGray(new Uint8Array(frame.rgba), frame.width, frame.height);
    session.addFrame(gray, now);
  }

  private onCalibrated(o: CalibrationOutcome): void {
    this.session = null;
    this.renderer?.releaseKept();
    setLabel(this.calibrateButton, 'Calibrate');
    this.calibrationCard.show(false);
    if (o.kind === 'not-found') {
      this.setMessage(
        'No blinking screen found. Is the calibration page running and in view of the camera?',
        'error',
      );
    } else if (o.kind === 'not-measured') {
      this.setMessage(
        'Corners locked, but the patterns could not be measured. Is the page full screen, and the whole screen in view?',
        'error',
      );
    }
    if (o.kind !== 'measured') return;
    const { result } = o;
    this.enhancer.setCalibration(result, o.held, o.reference);
    this.calibratedQuad = this.quad;
    this.enhanceToggle.checked = true; // it applies the calibration
    this.cameraBlur =
      result.blur !== null ? { sigma: result.blur, width: o.sharpWidth } : this.cameraBlur;
    const parts = ['brightness and colour across the screen'];
    if (result.curve) parts.push('tone curve');
    if (result.matrix) parts.push('colours');
    if (result.blur !== null) parts.push(`camera blur (${result.blur.toFixed(1)} px)`);
    let note = '';
    if (!o.held) {
      note = o.reference
        ? ' This camera cannot hold its exposure, so it is followed in the surroundings of the screen: keep them in view.'
        : ' This camera cannot hold its exposure, and too little is visible around the screen to follow it, so colours may drift. Showing more of the desk or wall around the screen helps.';
    }
    if (o.clipped) {
      note +=
        ' White was too bright for the camera: lower the shared screen’s brightness (or Brightness here) and calibrate again for better results.';
    }
    this.setMessage(`Calibrated: corners locked; measured ${parts.join(', ')}.${note}`);
  }

  /** Forget the calibration (and stop one under way, unless it is the caller). */
  private dropCalibration(cancel = true): void {
    if (cancel) this.session?.cancel();
    this.enhancer.reset();
    this.calibratedQuad = null;
  }

  /**
   * After the corners moved: the calibration's maps belong to the screen,
   * so a nudge of the camera (tapping Pause on a phone) hardly changes
   * them. Far from where it was measured they would be wrong, so the
   * calibration is set aside until the screen is back there.
   */
  private checkCalibration(): void {
    if (!this.calibratedQuad) return;
    const moved = meanCornerDistance(this.quad, this.calibratedQuad);
    this.enhancer.suspend(moved > CALIBRATION_REACH);
    // Its view of the surroundings, though, only fits the exact spot.
    if (moved > this.tracker.options.moveThreshold) this.enhancer.dropReference();
  }

  /**
   * Lock exposure, focus and white balance for the measurement (issue #29),
   * so every pattern is seen with the same camera settings. Leaves a lock
   * the user set alone; without lock support, measures anyway.
   */
  private async lockForCalibration(): Promise<{ held: boolean; taken: boolean }> {
    if (this.lockAuto.checked) return { held: this.camera.exposureHeld, taken: false };
    if (!this.camera.info().canLock) return { held: false, taken: false };
    const taken = await this.camera.setAutoLocked(true);
    this.lockAuto.checked = taken;
    return { held: taken && this.camera.exposureHeld, taken };
  }

  /** Resolves once a few frames were rendered at full detail (at once if paused). */
  private fullDetail(): Promise<void> {
    if (this.paused || !this.stopLoop) return Promise.resolve();
    return new Promise((resolve) => this.detailWaiters.push(resolve));
  }

  /**
   * Recognize the text on the straightened screen (Tesseract.js, loaded on
   * first use) and show it, ready to copy.
   */
  private async readText(): Promise<void> {
    if (!this.stopLoop) {
      this.setMessage('Start the camera first.', 'error');
      return;
    }
    this.readTextButton.disabled = true;
    this.setMessage('Reading text… (the first time loads about 3 MB)');
    try {
      await this.fullDetail();
      const frame = this.renderer?.readOutput();
      if (!frame) throw new Error('no picture yet');
      const r = await this.textReader.read(toCanvas(frame));
      this.textOutput.value = r.text;
      byId('text-confidence').textContent = r.text
        ? `confidence ${Math.round(r.confidence * 100)}%`
        : 'no text found';
      if (!this.textPanel.open) this.textPanel.showModal();
      this.setMessage('');
    } catch (err) {
      this.setMessage(
        `Could not read text: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    } finally {
      this.readTextButton.disabled = false;
    }
  }

  /**
   * Recognize the text on the screen and redraw each legible line crisply
   * over the camera image, in the installed font that best matches it.
   * Called by the frame loop right after a full-detail frame.
   */
  private async makeSharpText(renderer: Renderer): Promise<void> {
    this.sharpTextWanted = false;
    const frame = renderer.readOutput();
    // Fonts are matched on the image without clean-up steps: its blur is the
    // camera's, which calibration measured the same way.
    const plain = renderer.readPlain();
    const thumb = renderer.readStats();
    if (!frame || !plain || !thumb) {
      this.sharpTextWanted = true; // try the next frame
      return;
    }
    this.sharpTextBusy = true;
    this.contentWatcher.reset(thumb);
    this.setMessage(
      this.textReader.loaded ? 'Finding text…' : 'Finding text… (the first time loads about 3 MB)',
    );
    try {
      const canvas = toCanvas(frame);
      const page = await this.textReader.readLayout(canvas);
      const blur = this.cameraBlur;
      const blurs = blur ? blursAround((blur.sigma * plain.width) / blur.width) : MATCH_BLURS;
      const lines = await styleLines(
        plain,
        linesFromOcr(page, canvas.width, canvas.height),
        undefined,
        blurs,
      );
      if (!this.sharpTextToggle.checked || this.renderer !== renderer) return;
      // The screen changed while reading: this text is stale. The content
      // watcher has seen the change too, and asks again once it settles.
      const now = this.paused ? thumb : renderer.readStats();
      if (now && thumbDifference(now, thumb) >= CONTENT_CHANGE) {
        this.setOverlay(null);
        this.setMessage('Screen changed: sharp text off until it holds still.');
        return;
      }
      this.setOverlay(lines.length ? (ctx, w, h) => drawSharpText(ctx, lines, w, h) : null);
      this.setMessage(
        lines.length
          ? `Sharp text: ${lines.length} line${lines.length > 1 ? 's' : ''} redrawn in ${fontSummary(lines)}.`
          : 'Sharp text: no clear text found.',
      );
    } catch (err) {
      this.setMessage(
        `Could not read text: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    } finally {
      this.sharpTextBusy = false;
    }
  }

  private setOverlay(overlay: OverlayDrawer | null): void {
    this.overlay = overlay;
    this.renderer?.setOverlay(overlay);
  }

  /** With sharp text on: drop it when the content changes, redo it once it holds still. */
  private watchContent(stats: Stats): void {
    if (!this.sharpTextToggle.checked || this.sharpTextBusy || this.sharpTextWanted) return;
    const state = this.contentWatcher.update(stats);
    if (state === 'changing') {
      this.setOverlay(null);
      this.setMessage('Screen changed: sharp text off until it holds still.');
    } else if (state === 'settled') {
      this.setOverlay(null);
      this.sharpTextWanted = true;
    }
  }

  private toggleLock(): void {
    if (this.tracker.state === 'locked') {
      this.tracker.unlock();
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
    // For screen readers, only the changes of state: the visible text also
    // counts percentages, several times a second.
    const spoken = !this.autoDetect.checked
      ? ''
      : { locked: 'Screen locked', tracking: 'Screen found', searching: 'Looking for a screen' }[
          state
        ];
    if (this.detectAnnounce.textContent !== spoken) this.detectAnnounce.textContent = spoken;
    this.lockButton.textContent = state === 'locked' ? 'Unlock corners' : 'Lock corners';
    if (!this.autoDetect.checked) {
      this.detectStatus.textContent = this.manual ? 'corners set by hand' : '';
      this.detectStatus.className = 'status';
    } else if (state === 'locked') {
      this.detectStatus.textContent =
        this.refined !== null
          ? `screen locked, edges fitted to ${this.refined.toFixed(1)} px`
          : 'screen locked';
      this.detectStatus.className = 'status found';
    } else if (state === 'tracking') {
      this.detectStatus.textContent = `screen found (${Math.round(this.lastConfidence * 100)}%)`;
      this.detectStatus.className = 'status found';
    } else {
      this.detectStatus.textContent = 'looking for a screen…';
      this.detectStatus.className = 'status searching';
    }
  }

  /**
   * Twice a second, re-estimate the colour correction from the output and
   * look for changed content. The readback is asynchronous: statistics
   * requested now arrive a frame or two later, so the render loop never
   * waits for the GPU.
   */
  private updateStats(renderer: Renderer): void {
    const stats = renderer.takeStats();
    const now = performance.now();
    if (this.session?.measuring) {
      // Measuring the calibration: every statistics image counts.
      if (stats) this.session.addStats(stats, renderer.aspect, now);
      if (this.session?.measuring) renderer.requestStats(true);
      return;
    }
    if (stats) {
      if (this.enhanceToggle.checked) this.enhancer.update(stats);
      // (Exposure may be followed faster than content needs watching.)
      if (now - this.lastContentCheck >= 450) {
        this.lastContentCheck = now;
        this.watchContent(stats);
      }
    }
    if (!this.enhanceToggle.checked && !this.sharpTextToggle.checked) return;
    const interval = this.enhancer.following ? 150 : 500;
    if (now - this.lastStats >= interval && renderer.requestStats()) this.lastStats = now;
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
    if (toggle === this.denoiseToggle) return 'denoising';
    return '';
  }

  private stopRendering(): void {
    this.stopLoop?.();
    this.stopLoop = null;
    this.flushDetailWaiters();
  }

  private showInfo(): void {
    this.showOutputStatus();
    if (this.paused) {
      this.info.textContent = `${this.trackText} · paused`;
      return;
    }
    const fps = this.fps.rate;
    const sr = this.renderer?.superResolved ? ' · super-resolved ×2' : '';
    const calibrated = !this.enhancer.calibrated
      ? ''
      : this.enhancer.activeMaps
        ? ' · calibrated'
        : ' · calibration off: the screen moved';
    const shed = this.shed.length ? ` · to keep up, turned off ${this.shed.join(', ')}` : '';
    this.info.textContent = `${this.trackText}${fps ? ` · rendering ${Math.round(fps)} fps` : ''}${sr}${calibrated}${shed}${this.profileText}`;
  }

  /** What the audience sees, in a word or two under the output. */
  private showOutputStatus(): void {
    const moved = this.enhancer.calibrated && !this.enhancer.activeMaps;
    const text = [
      this.paused ? 'paused' : '',
      moved ? 'calibration off: the screen moved' : this.enhancer.calibrated ? 'calibrated' : '',
    ]
      .filter(Boolean)
      .join(', ');
    if (this.outputStatus.textContent === text) return;
    this.outputStatus.textContent = text;
    this.outputStatus.className = `status ${this.paused || moved ? 'searching' : 'found'}`;
  }

  private async populateCameras(): Promise<void> {
    // (Without permission yet, cameras have no ids.)
    const cameras = (await this.camera.list()).filter((c) => c.deviceId);
    const current = this.camera.track?.getSettings().deviceId ?? this.camera.remembered;
    this.cameraList.replaceChildren(
      this.cameraList.querySelector('legend')!,
      ...cameras.map((c) => {
        const label = document.createElement('label');
        label.className = 'choice';
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'camera';
        radio.value = c.deviceId;
        radio.checked = c.deviceId === current;
        label.append(radio, c.label);
        return label;
      }),
    );
    this.cameraList.hidden = cameras.length === 0;
    if (!this.cameraMenu.classList.contains('live')) this.cameraMenu.hidden = cameras.length < 2;
  }

  private async applyLock(): Promise<void> {
    const wanted = this.lockAuto.checked;
    const ok = await this.camera.setAutoLocked(wanted);
    if (!ok && wanted) {
      this.lockAuto.checked = false;
      this.setMessage('This camera doesn’t allow locking exposure and focus.', 'error');
    } else if (wanted && !this.camera.exposureHeld) {
      this.setMessage('This camera held what it can, but not its exposure.');
    }
    this.enhancer.setLocked(this.lockAuto.checked && this.camera.exposureHeld);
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

  private setMessage(text: string, kind: 'info' | 'error' = 'info'): void {
    this.message.textContent = text;
    this.message.classList.toggle('error', kind === 'error');
  }
}

/**
 * How far the corners may be from where they were calibrated (mean distance,
 * fraction of the camera frame) for the calibration to still apply.
 */
const CALIBRATION_REACH = 0.04;
/** Full-detail frames to wait for before reading text: denoising needs a few. */
const DETAIL_FRAMES = 6;
/** Widest image given to text recognition on phones (memory). */
const HANDHELD_OCR_WIDTH = 1600;

/** RGBA pixels (row 0 at the top) on a 2D canvas, for text recognition. */
function toCanvas(frame: { width: number; height: number; rgba: Uint8Array }): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = frame.width;
  canvas.height = frame.height;
  const { buffer, byteOffset, byteLength } = frame.rgba;
  const bytes = new Uint8ClampedArray(buffer as ArrayBuffer, byteOffset, byteLength);
  canvas.getContext('2d')!.putImageData(new ImageData(bytes, frame.width, frame.height), 0, 0);
  const scale = isHandheld() ? HANDHELD_OCR_WIDTH / frame.width : 1;
  if (scale >= 1) return canvas;
  const small = document.createElement('canvas');
  small.width = Math.round(frame.width * scale);
  small.height = Math.round(frame.height * scale);
  const ctx = small.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, small.width, small.height);
  canvas.width = 0; // free its memory now rather than at the next collection
  return small;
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

/**
 * Brightness (sRGB-coded, like the ink masks Sharp text compares) of the
 * plain straightened image, for measuring blur.
 */
function plainGray(renderer: Renderer | null): SharpImage | null {
  const img = renderer?.readKept();
  if (!img) return null;
  const gray = new Float32Array(img.width * img.height);
  for (let p = 0, i = 0; p < gray.length; p++, i += 4) {
    gray[p] = (0.2126 * img.rgba[i]! + 0.7152 * img.rgba[i + 1]! + 0.0722 * img.rgba[i + 2]!) / 255;
  }
  return { gray, width: img.width, height: img.height };
}
