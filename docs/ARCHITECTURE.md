# CameraCable architecture

CameraCable turns a camera pointed at a laptop or phone into a clean,
rectangular, full-screen copy of that device's screen. No software runs on the
source device: everything happens in a web app on the capture device, which is
the one device that is reliably connected to the projector.

This document describes how the app is put together. It should be updated
whenever the structure changes.

## Goals and constraints

- **Zero setup on the source device.** The presenter only has to put their
  screen in front of the camera. (An optional calibration page, issue #15, may
  improve quality but must never be required.)
- **Runs in a browser.** Camera access requires a secure context (HTTPS, or
  `localhost` during development). We deploy to GitHub Pages.
- **Real time.** Full camera frame rate for display; detection can run slower.
- **Broad device support first.** WebGL2 is the rendering baseline. WebGPU is
  added later (issue #21) for compute-heavy features, with WebGL2 kept as the
  fallback.
- **No UI framework.** Plain TypeScript and DOM; the UI is small and the hot
  path is the GPU.

## Processing pipeline

```mermaid
flowchart LR
  subgraph Main thread
    CAM[Camera<br/>getUserMedia] --> VID[HTMLVideoElement]
    VID -->|every frame| UP[Upload to<br/>WebGL2 texture]
    UP --> WARP[Warp pass<br/>homography + bicubic]
    WARP --> FILT[Filter passes<br/>moiré, color, flat-field, temporal]
    FILT --> OUT[Output canvas<br/>preview / full screen]
    TRK[Corner tracker<br/>filter + lock] -->|homography| WARP
    UI[Manual corner handles] --> TRK
    STATS[Image statistics<br/>~1 Hz small readback] -->|uniforms| FILT
  end
  subgraph Detection worker
    DET[Find bright quad<br/>threshold, hull, line fit<br/>or edge outline] --> REF[Sub-pixel refine]
  end
  VID -->|downscaled ImageBitmap<br/>a few times / s| DET
  REF -->|corners + confidence| TRK
```

### 1. Capture (`src/capture/`)

Opens the camera with `getUserMedia`, preferring the rear camera at the
highest resolution available. Where the browser supports it
(`MediaStreamTrack.getCapabilities()`), it locks focus, exposure and white
balance, because auto-exposure tends to blow out a bright screen. iOS Safari
exposes few of these controls, so later stages must cope without them.
(Issue #2.)

### 2. Detection (`src/detect/`, runs in a Web Worker)

A few times per second (only when the worker is idle), the main thread draws
the video into a small canvas (480 px wide), and transfers its RGBA pixels to
a worker. The detector is plain TypeScript, with no OpenCV: the handful of
operations it needs are small, which avoids a ~10 MB download and keeps
everything unit-testable in Node.

1. Grayscale, 3×3 box blur, Otsu threshold.
2. For several thresholds around Otsu's: bright connected regions →
   convex hull → simplified hull → the four vertices spanning the most area.
3. Each corner is refined by intersecting lines fitted to the region boundary
   along the adjacent sides (this also recovers the virtual corners of
   rounded phone screens).
4. Candidates are scored on rectangularity (hull area / quad area),
   brightness contrast with a ring just outside, size, frame-border contact
   and closeness to the previous result. A candidate that encloses a nearly
   as good one wins, so a dark title bar does not split the screen.
5. The winner's sides are pushed outwards to the real border: an edge search
   reaching mostly outwards (up to 15% of the screen's longer side) finds
   dim parts that fell below every threshold, such as a phone's status and
   navigation bars or a dark title bar against a lit wall.
6. When no bright region is convincing (confidence below 0.6), the **edge
   detector** (`src/detect/edges.ts`) looks for the screen's outline
   instead: a dark-mode screen barely brighter than the room, or a screen
   against a wall as bright as itself. Sobel gradients are thinned and
   voted into a Hough transform (each pixel only near its own gradient
   orientation); quads are formed from two pairs of roughly opposite lines
   and scored by how much of each side is backed by edge pixels of
   consistent polarity, with a penalty when an edge carries on past a corner
   (a desk edge crossing the frame is not a screen side). Among the
   best-supported quads the largest wins, since a screen's outline encloses
   its content's rectangles; its sides are then fitted at sub-pixel accuracy.

When the tracker locks, one frame at up to 2048 px wide goes to the worker for
**sub-pixel refinement** (`src/detect/refine.ts`): about 40 short brightness
profiles across each side locate the edge, a robust line is fitted per side
(seeded by the two-point line most edge points agree with, so a notch cannot
drag it), and neighbouring lines are intersected. Along each profile the
border is the outermost darkening step before the image brightens again
(slide → dark bar → black bezel, then the room), located by a parabola fit to
the gradient peak; steps must clear a noise floor taken from the profile.

`src/detect/synthetic.ts` renders seeded synthetic scenes with a known screen
for tests and evaluation.

### Text recognition (`src/ocr/`)

**Read text** reads the final enhanced output back at full resolution
(`Renderer.readOutput`) and runs Tesseract.js (LSTM engine, compact English
model) on it in Tesseract's own worker. Tesseract.js is imported lazily, and
its worker, WASM engine builds and model are served from the app's `ocr/`
folder (`ocrAssetsPlugin` in `vite.config.ts` copies them from
`node_modules`), not from a CDN. They are left out of the service worker's
precache, since they are large and optional, and cached on first use. (Issue
#18.)

### Sharp text (`src/sharp-text/`)

**Sharp text** replaces each legible line of the camera's text with the same
text drawn crisply in a matching installed font:

1. Tesseract.js reads the output with its layout (`TextReader.readLayout`):
   lines, words, baselines and character boxes. `linesFromOcr` keeps
   confident lines, normalizes them to image coordinates and removes what a
   screen edge next to the text gets read as (a "|" word, a quote mark glued
   to a word across a gap, an over-tall word box).
2. For each line, `inkColors` splits the pixels into background and ink by
   brightness (the ink colour from the most extreme quarter of its cluster,
   since stroke edges are blends), and `inkCoverage` gives a 0..1 ink mask.
   Lines with low contrast or a busy background are skipped. The ends of the
   first and last words are trimmed to their ink (`inkBound`).
3. Fonts: the installed ones among a list of common families
   (`installedFonts`: a family counts as installed if text in it measures
   unlike the generic fallbacks; free fonts come first so Linux aliases such
   as Helvetica for Liberation Sans keep their real name). Each candidate is
   sized so the line's ink is as tall as observed (measured at half coverage,
   which a symmetric blur leaves in place), drawn word by word at the OCR
   boxes, and compared with the observed mask by normalized correlation
   after blurring it to the best of a few blur widths. Matching blur matters:
   compared sharp, bold fonts win, because their wide strokes look like
   blurred thin ones. Regular weights are tried first, bold only for the
   three best families, on the 12 longest lines.
4. `chooseFonts` gives every line the page's best font unless another is
   clearly better for it (titles); each line's size is then refined a little
   and `harmonizeSizes` snaps nearly equal sizes of one font together. Line
   heights are measured within the line's own OCR box: lines set close
   together would otherwise lend each other their ascenders and descenders.
5. Verification, because real photos are full of things OCR reads as text
   (icons, thumbnails, a neighbouring pane merged into the line). At the
   chosen font and size, each word is scored on its own columns
   (`columnMatch`) and must not need more than a 20% stretch to fit its box.
   Failing words at a line's ends are dropped; a failing word in the middle
   leaves the whole line as the camera shows it, since a half-redrawn line
   looks worse than either. On the real photos, junk scores near 0 and real
   words 0.5 to 0.9; the threshold is 0.45.

The renderer draws the result with `setOverlay`: a 2D canvas at the shown
size (redrawn when that changes), blended over the presented image, so the
preview, full screen and the projector window all show it. A background
patch goes under each redrawn word to hide the camera's blurred letters,
filled with a gradient between the background colours found at the line's
two ends (slide backgrounds are often gradients). The work is
split into slices of about 12 ms so the frame loop keeps running. While it
is on, `ChangeWatcher` compares the twice-a-second thumbnails (normalized
for exposure): a change hides the overlay, and once the content holds still
for a moment the text is found again. A result that arrives after the
content changed is thrown away. (Issue #19.)

### Calibration page (`calibrate.html`, `src/detect/calibration.ts`)

Optional: the shared device opens `calibrate.html`, which alternates the
whole screen between white and dark grey, one second each (slow, to stay far
from photosensitivity flash limits). **Calibrate** in the app then grabs
detection-size frames ten times a second and keeps their per-pixel minimum
and maximum (`BlinkAccumulator`). Their difference is bright exactly where
the screen is, whatever else in view is bright, so the ordinary detector
finds it on the difference image. The corners are locked and, on the next
frame in the white phase, refined at full resolution. On a later white
frame the enhancer is **colour-calibrated** (`Enhancer.calibrate`): flat
field and white balance are measured from the plain white screen and then
held fixed, while only the black level keeps following the content. Without
calibration they are re-estimated from whatever the screen shows, which
fails on content with little white. The calibration is dropped when the
locked corners move or are unlocked. The accumulator restarts every few
cycles so a bumped camera does not smear it, and gives up after 20 s.
(Issues #15, #27.)

### Evaluation (`eval/`)

`npm run eval` runs the whole detection pipeline (`src/detect/pipeline.ts`:
detect at 480 px, refine at full resolution, as the app does) on 18
pinhole-projected synthetic scenes at 1280×720, laptops, phones and a tablet
under various poses and conditions, and on any annotated real photos in
`eval/real/<screen>/` (see its README). It prints corner error in
full-resolution pixels and aspect error, and fails unless every scored scene is within 2 px, the median is
under 0.75 px and the aspect error is under 3%. Known limitations are listed
with an issue number and reported but not scored. CI runs it.

(Issues #4, #8, #14, #22.)

### 3. Tracking (`src/track/`)

The camera is assumed to be static (on a stand or propped up). The tracker
smooths corners over time (One-Euro filter), locks once they are stable, and
while locked only accepts a new detection that is confident and consistent,
for example after someone bumps the camera. Manual corners from the UI
override detection. (Issues #5, #6.)

### 4. Geometry (`src/geometry/`)

Pure, unit-tested math:

- 4-point homography (DLT) and its inverse
- quad utilities (ordering, convexity, area)
- aspect-ratio estimation from the homography, snapping to common ratios
  (issue #9)

### 5. Rendering (`src/gl/`)

A small WebGL2 pass framework. Each **pass** is a fragment shader plus its
input textures, uniforms and output target (a texture or the canvas). Passes
are deliberately self-contained (texture in, texture out, a few uniforms) so
they port mechanically to WGSL for the WebGPU path.

Per-frame passes, in order:

| Pass      | What it does                                                                                                                                                                                                              | Issue    |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| upload    | Copy the current video frame into a texture                                                                                                                                                                               | #3       |
| warp      | Map each output pixel through the homography into the camera frame and sample: bicubic, or up to 3×3 samples over the pixel's footprint where the warp shrinks the image, so resampling adds no aliasing                  | #3, #12  |
| chroma ×2 | Edge-aware smoothing, horizontal then vertical: chroma over neighbours of similar brightness (colour moiré), brightness only over neighbours within ~5% (faint light/dark moiré ripples); text and shape edges stay sharp | #12, #25 |
| color     | In linear light: divide by the smooth brightness falloff (flat field), white-balance gains, levels                                                                                                                        | #10, #11 |
| sharpen   | Unsharp mask against a 5×5 blur, clamped to the nearby range plus a little slack: crisper text without halos (a plain copy when off); mipmapped for present                                                               | #20      |
| super-res | ×2 CNN on brightness, in place of sharpen when the output is shown more than 1.25× larger than it is (see below)                                                                                                          | #20      |
| temporal  | Running average with per-pixel change detection (noise, flicker)                                                                                                                                                          | #13      |
| present   | Draw to the canvas, letterboxed to the target aspect ratio (mipmapped, so a smaller preview is anti-aliased)                                                                                                              | #3       |
| overlay   | With sharp text on: blend the crisp text overlay (a 2D canvas at the shown size) over the presented image                                                                                                                 | #19      |

**Super-resolution** (`src/gl/super-resolution.ts`). A projector usually
shows the output larger than the camera captured it, and bilinear upscaling
leaves text soft. A tiny convolutional network (about 1,800 weights, defined
in `tools/sr/model.py`) predicts the brightness detail bilinear upscaling
misses: a 3×3 convolution to 4 features, five 3×3 layers of CReLU (features
and their negatives, so 8 inputs) to 4 features, and an output layer whose 4
channels are the residuals of the 4 output pixels each input pixel becomes
(pixel shuffle), added to bilinear upscaling of the colour image. Each layer
is one pass at the input size that reads all 4 features from one RGBA16F
texture with `texelFetch` (edges clamped), and 18 `mat4` uniforms hold its
weights; a final pass at twice the size picks each pixel's residual. It
needs half-float render targets (`EXT_color_buffer_float`) and is skipped
without them. It replaces the sharpen pass rather than following it: the
model already sharpens, and both together overshoot into hollow strokes.

The model is trained in PyTorch on synthetic screens (slides, documents and
UI drawn with many fonts) degraded like camera footage: blur from nearly
sharp to badly out of focus, sub-pixel shifts, 2× area downsampling, exposure
wobble and noise. `tools/sr/README.md` has the commands; `export.py` writes
`src/gl/sr-weights.ts` and a golden input/output pair, and
`src/gl/sr-reference.test.ts` runs the same computation on the CPU
(`src/gl/sr-reference.ts`) against PyTorch's output, so a wrong weight
layout fails the tests.

Statistics that span the whole image (white point, brightness model) change
slowly, so twice a second the renderer draws its mipmapped warped image into a
128 px wide target and reads that back (the average, min and max images
stacked in one target, read asynchronously into a pixel buffer behind a
fence, so the render loop never waits for the GPU); `src/quality/` turns it into
correction parameters (in linear light) that ease towards each new estimate.
The color pass applies them every frame. Besides the average of each
block, the readback has a min and a max filter (the `extremes` pass): the
darkest and brightest pixel of each block, chosen by luma and kept whole so
channels from different pixels are never mixed, plus a flag for blocks with
a clipped channel. The estimate works roughly like a camera:

- **White balance:** the colour of the brightest tenth of the averaged
  blocks the camera did not clip (clipping judged on the camera's bytes,
  since the flat field lifts unclipped background above 1). The cast is
  trusted only where real light sources put it: anywhere along the
  blue–orange Planckian locus, but only a little towards green or magenta;
  further out the bright content is probably coloured and is left alone.
- **Highlights:** after the gains each channel is capped at the camera's
  clip level, so clipped highlights come out neutral, as in raw converters.
- **Levels:** white is the brightest tenth of the max-filtered blocks, so
  text-filled areas count as background, not grey. Black removes haze: the
  darkest min-filtered pixels (real text strokes, not text blurred into
  grey) minus 3% of white, since dark text is often dark grey rather than
  black.

`npm run eval:real` scores colour (mean ΔE) and tone (L* histograms)
against the real photos. Mipmaps on the warped and corrected
images also anti-alias the preview when it is drawn smaller than the output. That is the main thing WebGPU compute would
improve, along with FFT moiré filtering and ML inference.

**Frame rate** (issue #33). Rendering runs once per camera frame
(`requestVideoFrameCallback`), which also reports how many camera frames
the browser presented. When we render fewer than 85% of them over 3 s,
`SpeedGovernor` asks the app to turn off the costliest remaining step
(**Keep up with the camera**, on by default): super-resolution, then moiré
reduction, then denoising, then sharpening, one per window so each step's
effect is seen first. Turned-off steps are named in the info line and come
back when ticked again. Opening the app with `?profile` shows the GPU time
of each pass (timer queries, or with `?profile=finish` wall-clock time with
a one-pixel read after each pass, for GPUs whose timers read zero).

### 6. UI (`src/ui/`, `src/app/`)

The app moves through three states:

```
setup (camera + overlay of detected quad) → preview (straightened) → present (full screen)
```

Presentation uses the Fullscreen API, the Screen Wake Lock API, an idle
cursor hide and, on desktop Chrome, the Window Management API to put the
output on the projector while controls stay on the primary display. (Issue #7.)

The **projector window** (`src/ui/projector-window.ts`) is the alternative
that keeps the controls visible: a same-origin popup, placed on the chosen
display, shows the output canvas through `canvas.captureStream()` in a
`<video>`. Rendering stays in the main window's WebGL context; while the
popup is open the renderer draws at the popup's size in device pixels
(`Renderer.canvasSize`) and the preview shows that canvas scaled down. The
popup is opened with Chromium's `fullscreen` window feature, which takes
effect with the window-management permission; otherwise double-clicking it
goes full screen. (Issue #23.)

The toolbar in `index.html` groups the controls by task (camera, screen,
image, output, text). Each group has a "?" button that opens an explanation
using the native Popover API. `src/ui/help.ts` only positions it under its
button, and browsers without popovers hide the buttons in CSS. Every control
also has a short `title` hint. When you add a control, describe it in its
group's popover too.

### 7. Installable and offline (`src/pwa/`, `public/`)

A web app manifest and icons make the app installable. The service worker
(`src/pwa/sw.ts`) is built to `sw.js` at the site root by a small Vite plugin
(`precachePlugin` in `vite.config.ts`) that fills in the list of every built
and public file. Installing it caches the whole app; pages are fetched from
the network first (so updates arrive) with the cache as the offline
fallback, and hashed assets come from the cache. A new build has new file
names, hence a new cache version, and the old cache is deleted on
activation. The service worker is registered in production builds only.
(Issue #16.)

## Conventions

- **Coordinates.** Corners and homographies use **normalized video
  coordinates**: `(0, 0)` is the top-left of the camera frame and `(1, 1)` the
  bottom-right. Corner order is always **TL, TR, BR, BL**.
- **Homography direction.** The warp shader needs output UV → camera UV, so
  the homography stored for rendering maps the unit square onto the detected
  quad.
- **Texture orientation.** Row 0 of every texture is the **top** of the
  image (video frames are uploaded without flipping). In offscreen passes the
  vertex shader's `vUv` is therefore already image coordinates with a top-left
  origin; only the final present pass flips, because the canvas has a
  bottom-left origin.
- **Debug corners.** Until detection and manual handles exist, corners can be
  given in the URL: `?corners=x0,y0,x1,y1,x2,y2,x3,y3` (normalized, TL TR BR
  BL). Without it the whole camera frame is used.
- **Matrices** are stored row-major in TypeScript and transposed when uploaded
  to GLSL (which is column-major).
- **Threads.** The main thread owns the camera, WebGL and the DOM. CPU-heavy
  work (detection, statistics if they grow) goes in workers. Never block the
  render loop on a worker reply.

## Source layout

```
index.html            Entry page
src/
  main.ts             Bootstrap: capability checks, start the app
  app/                App state machine and wiring
  capture/            Camera acquisition and track controls
  detect/             Detection worker and client, detector, synthetic scenes
  geometry/           Homography, quads, aspect ratio (pure functions)
  track/              Temporal filtering and lock logic
  gl/                 WebGL2 context, pass framework, shaders
  quality/            Image statistics and correction parameters
  platform/           Browser feature detection
  ui/                 Overlay, corner handles, controls
  pwa/                Service worker and install prompt
  ocr/                Text recognition (Tesseract.js, loaded on demand)
  sharp-text/         Font matching and crisp re-rendering of recognized text
public/               Manifest and icons, copied to the site root
eval/                 Detection benchmark: synthetic scenes and real photos
tools/sr/             Training the super-resolution model (Python, PyTorch)
docs/                 Design documents
.github/workflows/    CI and GitHub Pages deploy
```

Directories are created as their issues are worked on.

## Future work

Tracked under the **Future** milestone: ML corner detector (#17), WebGPU (#21) and, with its compute shaders, frequency-domain removal of strong
brightness moiré (#25). Testing on real phones and laptops is tracked in #24
and #26.
