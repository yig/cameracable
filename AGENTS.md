# AGENTS.md

Guidance for AI coding agents (and humans) working in this repository.

## Project

CameraCable is a browser app that finds a laptop or phone screen in a camera
feed, straightens it into a rectangle, cleans up the image and shows it full
screen on a projector. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
before making structural changes, and update it when the structure changes.

## Stack

- TypeScript (strict), Vite, no UI framework
- WebGL2 for rendering (WebGPU later, issue #21)
- Screen detection in plain TypeScript, run in a Web Worker (no OpenCV)
- Vitest for unit tests, ESLint + Prettier

## Commands

```bash
npm install          # once
npm run dev          # dev server on http://localhost:5173
npm run dev:https    # HTTPS dev server, for testing on a phone
npm run check        # typecheck + lint + format check + tests: run before every commit
npm run test:browser # the whole app in Chromium with a synthetic camera (about 1.5 min)
npm run eval         # detection benchmark: run after any change to src/detect/
npm run eval:real    # replay the real photos through the app (needs uv; see below)
npm run build        # production build to dist/
```

## Workflow

- Work is tracked in GitHub issues on `yig/cameracable`, grouped into
  milestones (M1 prototype, M2 image quality, Future). Pick up an issue,
  keep the change scoped to it, and reference it in commits (`Refs #3`,
  or `Closes #3` when complete).
- Commit after each self-contained unit of work, with a short imperative
  subject line and a body explaining why.
- `npm run check` must pass before committing.
- New ideas outside the current issue go into a new issue, not into the
  current change.

## Code conventions

- **Coordinates:** corners and homographies use normalized video coordinates,
  `(0,0)` top-left to `(1,1)` bottom-right. Corner order is always
  TL, TR, BR, BL.
- **Matrices:** row-major in TypeScript; transpose when uploading to GLSL.
- **Pure math stays pure.** `src/geometry/` and `src/track/` must not touch
  the DOM or WebGL, and must have unit tests.
- **Shader passes are self-contained:** inputs are textures and uniforms,
  output is one texture or the canvas. This keeps a WGSL port mechanical.
  Keep shaders in `src/gl/shaders/` as `.glsl` files imported with `?raw`.
- **Never block the render loop.** Detection and other CPU-heavy work runs in
  workers and replies asynchronously; the renderer always uses the latest
  available corners.
- Degrade gracefully when browser features are missing (camera track
  controls, Wake Lock, Window Management API): feature-detect, never assume.
- Prefer small modules with explicit exports. No default exports.

## Testing

- Unit-test geometry, tracking and scoring logic with Vitest (`*.test.ts`
  next to the source).
- Camera and WebGL code can't run in Vitest's environment. `npm run
test:browser` runs the app in Chromium (Playwright) with a synthetic camera
  (`e2e/camera.js`): a tilted screen with a cast, haze and automatic
  exposure, which tests control through `window.cam`. Run it after changing
  `src/app/`, `src/gl/`, `src/calibration/` or `src/capture/`, and add a
  test there for bugs that only show in the running app.
- Detection quality is measured by `npm run eval` (see `eval/` and the
  architecture document). A detection change must keep it passing; add a
  scene for any new case you fix, and real photos to `eval/real/` when you
  have them.

## Real-photo replay (run it on the user's own computer)

`npm run eval:real` replays every annotated photo in `eval/real/` through the
real app: a fake camera showing the photo, its true corners, Present mode at
projector size (1920×1080). It screenshots each enhancement setting, turns
on Sharp text, and scores the screenshots against the ground-truth
screenshots. It writes `eval/out/replay/report.md` (sharpness and colour
scores, the fonts Sharp text matched, how long it took) and
`<photo>_compare.png` labelled crops of every setting. It needs
`uv` for the Python steps, and uses the installed Google Chrome where there
is one (`npx playwright install chromium` otherwise).

Font matching can only pick fonts installed on the machine running the
browser, and timings mean nothing on a software GPU, so the cloud container
cannot judge Sharp text or super-resolution speed. When you run on the user's
own computer (the `CLAUDE_CODE_REMOTE` environment variable is not set),
do this without being asked:

- at the start of a session, if `eval/out/replay/report.md` is missing or
  older than the last commit touching `src/sharp-text/`, `src/gl/` or
  `src/quality/` (`git log -1 --format=%ct -- src/sharp-text src/gl src/quality`);
- after you change any of those directories.

Then read the report, look at the `_compare.png` images, and tell the user
which fonts were matched (and whether they look right next to the truth),
the scores per setting, and the Sharp text times. Note anything wrong in a
GitHub issue. A full run takes a few minutes; `node eval/replay/run.mjs
<name>` reruns one photo after `uv run eval/replay/prepare.py`.
