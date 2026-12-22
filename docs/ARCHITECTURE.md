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

Opens the camera with `getUserMedia`, preferring the rear camera, at 4K where
available (the **Resolution** menu asks for less). Where the browser supports it
(`MediaStreamTrack.getCapabilities()`), it locks focus, exposure and white
balance, because auto-exposure tends to blow out a bright screen. iOS Safari
exposes few of these controls, so later stages must cope without them.
Constraints applied as `advanced` are best effort, so what counts as locked
is read back from the track's settings (`exposureHeld`). A start that is
overtaken by a newer one stops its own stream. (Issues #2, #35, #46.)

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
(`Renderer.readOutput`, after a few frames with `Renderer.fullDetail`) and runs Tesseract.js (LSTM engine, compact English
model) on it in Tesseract's own worker. Tesseract.js is imported lazily, and
its worker, WASM engine builds and model are served from the app's `ocr/`
folder (`ocrAssetsPlugin` in `vite.config.ts` copies them from
`node_modules`), not from a CDN. They are left out of the service worker's
precache, since they are large and optional, and cached on first use. The
recognizer is shut down after a minute unused (15 s on phones), and phones
give it an image at most 1600 px wide. (Issues #18, #58.)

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
   after blurring it to the best of a few blur widths (a narrow range around
   the camera's blur when calibration measured it). Matching blur matters:
   compared sharp, bold fonts win, because their wide strokes look like
   blurred thin ones. Regular weights are tried first, bold only for the
   three best families, on the 12 longest lines. Steps 2 to 5 use the image
   without the clean-up steps (`Renderer.readKept`, the same
   frame as the statistics, which arrive later), so its blur is the
   camera's own, whatever is switched on (issue #40).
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
for exposure) tile by tile, since one replaced line hardly changes the
average of a slide: a change hides the overlay, and once the content holds still
for a moment the text is found again. A result that arrives after the
content changed is thrown away. (Issue #19.)

### Calibration (`calibrate.html`, `src/calibration/`, `src/detect/calibration.ts`)

Optional: the shared device opens `calibrate.html`, which goes full screen
(or, on an iPhone, which has no Fullscreen API for pages, asks to be added to
the Home Screen, where its own manifest opens it with no browser bars) and
plays a fixed cycle of ten patterns, 0.75 s each (`src/calibration/patterns.ts`):

1. plain white;
2. six **black windows**, each covering half the screen: the left half, the
   middle half and the right half, then the same three vertically. Every
   pattern is half white, so an automatic exposure barely moves, and every
   spot is black in at least one window at least a quarter of the screen
   from its edge, away from the bloom along the black/white boundary;
3. a **grey ramp**: eight patches at known levels, shuffled so no half of
   the screen is darker than the other (and the pattern cannot be confused
   with a window);
4. **colour patches**: red, green, blue, white, cyan, magenta, yellow, black;
5. black **squares** tilted by 5°, whose edges give the camera's blur.

**Calibrate** in the app first finds the screen: detection-size frames ten
times a second, their per-pixel minimum and maximum over a little more than
one cycle (`BlinkAccumulator`). Their difference is bright exactly where the
screen is, whatever else in view is bright, so the ordinary detector finds it
on the difference image. The accumulator restarts every few cycles so a
bumped camera does not smear it, and gives up after 45 s. The corners are
locked and, on a frame of the white phase, refined at full resolution; they
then stay put until the measurement ends (half-black patterns would mislead
the detector).

`CalibrationSession` (`src/calibration/session.ts`) runs these stages, with
their timeouts; the app gives it frames and statistics, and does what it asks
through `CalibrationHost` (issue #57).

Then the app **locks exposure, focus and white balance** where the camera
allows it (issue #29), waits for it to settle, and reads the statistics image
of every frame. `classify` (`src/calibration/measure.ts`) correlates each
with the expected luma of every pattern and keeps it only if one pattern
clearly wins two frames in a row (frames caught mid-change mix two patterns
and fail; a device too slow for two readings per pattern gets by with one).
On a frame of the squares it also reads the plain straightened image at full
detail.
Once every pattern has been seen twice (or after 2.5 cycles),
`buildCalibration` turns the per-pattern medians into:

- **white and black maps** (issue #28): the camera's reading of the screen's
  white and black at every spot, so vignetting, the screen's own falloff,
  colour cast and glare or room light (haze, often stronger on one side) are
  all corrected per pixel. A spot's white is the average over the patterns
  where it is white and far from an edge; its black is from the window that
  covers it furthest from the window's edge. Exposure differences between
  patterns are fitted first (least squares on log ratios of spots white in
  both), so the maps survive a camera that could not be locked;
- a **tone curve** (issue #31) per channel, from the ramp: the camera's
  level of each patch against the screen's true linear level, monotone and
  piecewise linear;
- a **3×3 colour matrix** (issue #32), from the colour patches after the
  maps and the curve, by least squares pulled towards identity and scaled
  so white stays white;
- the **camera blur** (issue #30): every edge of every square is fitted with
  a blurred step (error function); the median width σ, in plain image pixels,
  narrows the blur widths Sharp text tries (`blursAround`).

The colour pass then works in its **calibrated mode**: per pixel and channel,
`(camera − black) / (white − black)`, the curve, then the matrix. Nothing is
estimated from the content any more.

If the camera could not be locked, its exposure and white balance are
followed (`Enhancer.followExposure`), best in the **surroundings of the
screen** (issue #53, `src/calibration/reference.ts`). The statistics include a
64 px wide view of the whole camera frame; calibration picks the spots of
desk and wall there whose brightness, after removing the fitted exposures,
stayed the same through all patterns (spots the screen lights up do not),
and afterwards the median ratio at those spots is the exposure per channel.
Without such spots, the content gives only bounds: nothing on the screen is
brighter than its white or darker than its black there. Between the bounds
the last value stands, so a dark slide is not taken for a dark camera.

The maps belong to the screen, not to the camera frame, so the calibration
survives a nudge of the camera (as when tapping Pause on a phone); only the
view of the surroundings is given up then. When the corners are further than
4% of the frame from where they were calibrated, it is set aside and colour
is estimated until they are back. Restarting or switching the camera drops
it. All of the measurement is pure code,
tested against a simulated camera (vignette, cast, haze, a tone curve, extra
saturation, exposure that changes per pattern, blur). (Issues #15, #27, #28
to #32.)

Statistics that span the whole image (white point, brightness model) change
slowly, so twice a second the renderer mipmaps its warped image and draws it into a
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
against the real photos. That is the main thing WebGPU compute would
improve, along with FFT moiré filtering and ML inference.

**Output size** (issues #51, #54, #55). The straightened image has the
resolution the camera captured (of whichever side of the quad kept more
detail), but no more pixels than are shown: the warp averages up to 4×4
samples where it shrinks. Reading text, measuring blur and freezing the
image set `Renderer.fullDetail` for the full size. Mipmaps are made only when
an image is drawn smaller than it is (`RenderTarget.useMipmaps`), and passes
that would only copy are skipped.

**Frame rate** (issues #33, #61). The camera is asked for 60 frames a second
up to 1080p (or 30, with the **Frame rate** menu), and for 30 at 4K: asked for 4K at 60, browsers may trade the size
for speed. A camera that has no 4K is asked for 60 once it is open
(`fasterConstraints`). Rendering runs once per camera frame
(`requestVideoFrameCallback`), which also reports how many camera frames
the browser presented. When we render fewer than 85% of them (of 30 a second, if the
camera is faster) over 3 s,
`SpeedGovernor` asks the app to turn off the costliest remaining step
(**Keep up with the camera**, on by default): super-resolution, then moiré
reduction, then denoising, then sharpening, one per window so each step's
effect is seen first. Turned-off steps are named in the last line of the Adjust panel and come
back when ticked again. The denoising and sharpening shaders read between pixels, so that
the texture unit averages neighbours for them, with the same result as
reading every pixel. Camera frames must be copied with a whole-frame `texImage2D`:
Safari does only that on the GPU. Opening the app with `?profile` shows the time of that copy and the GPU time
of each pass (timer queries, or with `?profile=finish` wall-clock time with
a one-pixel read after each pass, for GPUs whose timers read zero).

**Memory and phones.** With every step on, a 4K frame needs hundreds of
megabytes of textures (the two half-float denoising buffers alone are
130 MB), and iOS reloads pages that use too much. So steps that are off
release their textures (`Renderer.releaseUnused`), and phones and tablets
(`src/platform/device.ts`: touch is the main input) start at 1080p with
Enhance and all its steps off. Turning on any step, or finishing a
calibration, turns Enhance on.

The choices are kept in `localStorage` (`src/app/settings.ts`, issue #52).
While the camera runs, the app also leaves a time stamp there every 5 s and
removes it when the page is hidden or closed; a fresh one at startup means
the page was killed, and the app starts one step lighter and says why.

**Errors while drawing** do not stop the frame loop: the next frame is
requested before the current one is drawn, and repeated failures show a
message.

### 6. UI (`src/ui/`, `src/app/`)

The app moves through three states:

```
setup (camera + overlay of detected quad) → preview (straightened) → present (full screen)
```

Presentation uses the Fullscreen API, the Screen Wake Lock API, an idle
cursor hide and, on desktop Chrome, the Window Management API to put the
output on the projector while controls stay on the primary display. (Issue #7.)

Where the page cannot go full screen (iPhone Safari allows the Fullscreen
API only for videos; iPad Safari has it with a `webkit` prefix),
`Presenter` makes the output fill the browser window instead and suggests
adding the app to the Home Screen, which opens it without browser bars.
Double-tap (detected from touch pointer events, since iOS does not reliably
send `dblclick`), F or Esc come back.

**Pause** (P or Space) freezes the output: the frame loop stops rendering,
detecting and measuring, and only redraws the last image
(`Renderer.presentLast`), which a canvas resize (entering full screen)
would otherwise clear. It cancels a calibration that is still measuring.

**Lost graphics.** The browser may take the WebGL context away (a GPU reset,
memory pressure, a backgrounded tab on a phone). The app calls
`preventDefault` on `webglcontextlost`, which asks for it back, and on
`webglcontextrestored` builds a new `Renderer` (every texture, buffer and
shader lived on the old context) and resumes by itself. The calibration,
colour estimate and Sharp text live in ordinary memory and carry over. While
paused, a copy of the frozen image kept for this is shown again, never a
live one. If the context does not come back
within 5 s, it asks for a reload.

The **projector window** (`src/ui/projector-window.ts`) is the alternative
that keeps the controls visible: a same-origin popup, placed on the chosen
display, shows the output canvas through `canvas.captureStream()` in a
`<video>`. Rendering stays in the main window's WebGL context; while the
popup is open the renderer draws at the popup's size in device pixels
(`Renderer.canvasSize`) and the preview shows that canvas scaled down. The
popup is opened with Chromium's `fullscreen` window feature, which takes
effect with the window-management permission; otherwise double-clicking it
goes full screen. (Issue #23.)

**Layout** (issue #59). By default only five controls show: Start camera
(with a menu to choose the camera), Calibrate, Adjust, Pause and Present. The
panel **Adjust** opens holds the screen and image settings, the single
clean-up steps sit behind a second disclosure in it (Fine-tune), and the
technical numbers are its last line. Projector window and display choice are
in a menu next to Present. Pressing Calibrate shows the calibration page's
address to open, copy or share (`src/ui/calibration-card.ts`).

The body is a grid exactly as high as the window, so the page does not
scroll: controls on top and the panel at the side in wide windows, both at
the bottom in upright ones. Messages and the panel take room from the
**stage**, never cover it. The stage is a CSS size container: container units
size each frame to its share and its content's aspect ratio (`--ratio`), and
a container query puts the views side by side or on top of each other,
whichever suits. `e2e/layout.e2e.ts` checks that nothing is cut off, down to a
320 px wide phone.

**Look** (issue #60): a 1980s home computer. `src/theme.css` holds the colours,
the keycap buttons and the fonts for both pages: a beige case, or charcoal when
the system is in dark mode. Green phosphor is for what a "screen" says (prompts,
messages); red is for the one main action. Scan lines and glow only ever go on
prompts, never over the camera or output picture, and the calibration patterns
are not themed. The fonts (VT323, Press Start 2P; SIL Open Font License, texts
in `public/font-licenses.txt`) are served with the app. Icons are 13×13 pixel
drawings. `src/theme.test.ts` checks the contrast of the colours.

Help texts and menus use the native Popover API; `src/ui/popovers.ts` only
places them next to their button. Every control also has a short `title`
hint. A new setting goes into the panel, with a paragraph in the help text of
its section; think twice before adding one to the default view.

### 7. Installable and offline (`src/pwa/`, `public/`)

A web app manifest and icons make the app installable. The service worker
(`src/pwa/sw.ts`) is built to `sw.js` at the site root by a small Vite plugin
(`precachePlugin` in `vite.config.ts`) that fills in the list of every built
and public file. Installing it caches the whole app; pages are fetched from
the network first (so updates arrive) with the cache as the offline
fallback, and hashed assets come from the cache. The cache version is a hash
of the built file names and the contents of pages and public files. On
activation all but the previous version are deleted (a tab still open on it
may need its lazy chunks). The text recognition files have a cache of their
own that new versions keep (issue #49). The service worker is registered in production builds only.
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
  calibration/        Calibration patterns, and measuring them (pure)
  platform/           Browser feature detection
  ui/                 Overlay, corner handles, controls
  pwa/                Service worker and install prompt
  ocr/                Text recognition (Tesseract.js, loaded on demand)
  sharp-text/         Font matching and crisp re-rendering of recognized text
public/               Manifest and icons, copied to the site root
e2e/                  Browser tests of the whole app with a synthetic camera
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
