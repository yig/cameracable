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
    DET[OpenCV.js<br/>find bright quad] --> REF[Sub-pixel refine]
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

A few times per second, the main thread sends a downscaled copy of the frame
(about 640 px wide, as a transferable `ImageBitmap`) to a worker. The worker
lazy-loads OpenCV.js and runs a classical pipeline:

grayscale → blur → threshold / edges → contours → polygon approximation →
convex quadrilaterals → scoring (area, inside/outside brightness contrast,
rectangularity, closeness to the previous result).

It returns four corners and a confidence. A refinement step fits lines to the
screen edges at higher resolution for sub-pixel corners. (Issues #4, #8.)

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

| Pass       | What it does                                                                                 | Issue |
| ---------- | -------------------------------------------------------------------------------------------- | ----- |
| upload     | Copy the current video frame into a texture                                                  | #3    |
| warp       | For each output pixel, map its UV through the homography into camera UV and sample (bicubic) | #3    |
| moiré      | Pre-filter sized to the estimated screen pixel pitch                                         | #12   |
| color      | 3×3 white-balance matrix, levels, gamma                                                      | #10   |
| flat-field | Divide by a smooth brightness model (vignetting, viewing angle)                              | #11   |
| temporal   | Running average with per-pixel change detection (noise, flicker)                             | #13   |
| present    | Draw to the canvas, letterboxed to the target aspect ratio                                   | #3    |

Statistics that span the whole image (white point, brightness model) change
slowly, so they are computed about once per second from a small CPU readback
rather than with GPU reductions. That is the main thing WebGPU compute would
improve, along with FFT moiré filtering and ML inference.

### 6. UI (`src/ui/`, `src/app/`)

The app moves through three states:

```
setup (camera + overlay of detected quad) → preview (straightened) → present (full screen)
```

Presentation uses the Fullscreen API, the Screen Wake Lock API, an idle
cursor hide and, on desktop Chrome, the Window Management API to put the
output on the projector while controls stay on the primary display. (Issue #7.)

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
  work (OpenCV, statistics if they grow) goes in workers. Never block the
  render loop on a worker reply.

## Source layout

```
index.html            Entry page
src/
  main.ts             Bootstrap: capability checks, start the app
  app/                App state machine and wiring
  capture/            Camera acquisition and track controls
  detect/             Detection worker, OpenCV loader, candidate scoring
  geometry/           Homography, quads, aspect ratio (pure functions)
  track/              Temporal filtering and lock logic
  gl/                 WebGL2 context, pass framework, shaders
  quality/            Image statistics and correction parameters
  platform/           Browser feature detection
  ui/                 Overlay, corner handles, controls
docs/                 Design documents
.github/workflows/    CI and GitHub Pages deploy
```

Directories are created as their issues are worked on.

## Future work

Tracked under the **Future** milestone: calibration page (#15), PWA (#16),
ML corner detector (#17), OCR (#18), font identification and sharp text
re-rendering (#19), super-resolution (#20), WebGPU (#21).
