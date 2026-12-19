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
npm run eval         # detection benchmark: run after any change to src/detect/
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
- Camera and WebGL code can't run in Vitest's environment; verify it in a
  real browser. Playwright with Chromium can use a fake camera
  (`--use-fake-device-for-media-stream`, `--use-file-for-fake-video-capture`)
  for automated checks.
- Detection quality is measured by `npm run eval` (see `eval/` and the
  architecture document). A detection change must keep it passing; add a
  scene for any new case you fix, and real photos to `eval/real/` when you
  have them.
