# CameraCable

**A camera is the cable.** Connecting laptops and phones to projectors is
always a struggle. CameraCable keeps one device permanently connected to the
projector. Point its camera at any screen you want to share, and it shows a
clean, straight, full-screen copy of that screen.

No software, cables or pairing on the device being shared.

## How it works

1. The camera sees the screen at an angle.
2. CameraCable finds the screen automatically (a bright, warped rectangle).
   You can also drag the corners yourself.
3. It straightens the screen into a perfect rectangle and cleans up the
   image: moiré, white balance, uneven brightness and noise.
4. Check the preview, then go full screen on the projector.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the technical design.

## Status

Early development. Progress is tracked in
[GitHub issues](https://github.com/yig/cameracable/issues) under milestones:

- **M1: Working prototype**: camera to straightened full-screen view
- **M2: Image quality**: precise corners, color, moiré, denoising
- **Future**: calibration page, OCR and sharp text re-rendering, ML, WebGPU

## Development

Requires Node.js 20 or newer.

```bash
npm install
```

```bash
npm run dev
```

Then open http://localhost:5173. Browsers only allow camera access on
`localhost` or over HTTPS. To test from a phone on the same network, use the
HTTPS dev server (accept the self-signed certificate warning):

```bash
npm run dev:https
```

Other commands:

| Command           | What it does                                           |
| ----------------- | ------------------------------------------------------ |
| `npm run build`   | Typecheck and build to `dist/`                         |
| `npm run preview` | Serve the production build                             |
| `npm test`        | Run unit tests (Vitest)                                |
| `npm run lint`    | ESLint                                                 |
| `npm run format`  | Prettier                                               |
| `npm run check`   | Typecheck, lint, format check and tests (what CI runs) |

## Browser support

The baseline is any browser with WebGL2 and `getUserMedia`: current Chrome,
Edge, Firefox and Safari on desktop and mobile. Camera controls (locking
focus, exposure and white balance) work best in Chrome on Android and
desktop. WebGPU support is planned for later features.

## License

Not yet chosen.
