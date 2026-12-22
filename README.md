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

## Using it

1. Open the app on the device connected to the projector and press
   **Start camera**.
2. Point the camera at the screen to share. The screen is outlined once it is
   found, and the corners lock when they are steady.
3. If the outline is wrong, drag the corner handles (a magnifier helps you
   place them) or press **Tap corners** under **Adjust** and tap the four
   corners.
4. Press **Present** (or F) for full screen. Double-click or press Esc to exit.

On phones and tablets the app starts light, to stay fast and within their
memory: a 1080p picture and every enhancement off. Turn on the ones you want
under **Adjust**, or pick 4K under **Resolution** there. (1080p runs at up to 60
frames a second if the camera can; 4K usually at 30.) Your choices are remembered.
If the page runs out of memory and the browser reloads it, it starts again
with less turned on, and says so.

**Read text** recognizes the text on the straightened screen (English, with
Tesseract.js running on the device) and shows it ready to copy. The first use
downloads about 3 MB from this site; nothing leaves the device.

**Sharp text** goes further: it redraws each clearly legible line crisply
over the camera image, in the installed font, weight, size and colours that
best match it. It is dropped as soon as the screen's content changes and
found again once the new content holds still (about a second or two on a
laptop). Lines on busy backgrounds, and text the recognizer is unsure of,
stay as the camera shows them. When the projector shows the image larger
than the camera captured it, a small neural network (**Super-resolution**)
adds the detail plain upscaling would blur.

If the screen is hard to find (other bright things in view, a dark screen),
press **Calibrate** and open the calibration page it shows
(`calibrate.html`; there are buttons to copy or share the link) on the screen
you are sharing. That page goes full screen
and cycles through white, half-black windows, a grey ramp, colour patches and
tilted squares. The app locks onto whatever blinks, locks the camera's
exposure where it can (otherwise it follows it in the desk or wall around the
screen, so keep some in view), and measures the screen's white and black at every spot, the
camera's tone curve and colours, and its blur, so colours and blacks stay
right whatever is shown next.

| Key        | Action                                         |
| ---------- | ---------------------------------------------- |
| F          | Full screen on/off                             |
| P or Space | Pause (freeze the output) or go live again     |
| L          | Lock or unlock the corners                     |
| D          | Show every detection candidate (debugging)     |
| Arrow keys | Nudge the focused corner handle (Shift: 10 px) |
| Esc        | Leave full screen, or cancel tapping corners   |

In desktop Chrome with several displays, **Choose display…** picks which one
to present on.

To keep the controls on the laptop while the projector shows the output,
press **Projector window**: the output opens in a second window (on the
chosen display, if any). Drag it to the projector and double-click it for
full screen.

The app can be installed (**Install app** in Chrome and Edge, or Add to Home
Screen in Safari) and then works offline: after the first visit everything it
needs is cached on the device.

## Status

Working, verified on synthetic scenes and a fake camera; real devices are
next. Progress is tracked in
[GitHub issues](https://github.com/yig/cameracable/issues) under milestones:

- **M1: Working prototype** (done): camera to straightened full-screen view
- **M2: Image quality** (done apart from testing on real devices): precise
  corners, dark and bright surroundings, color, moiré, denoising, a detection
  benchmark
- **Future**: done: installable offline app, projector window, calibration
  page, text recognition, sharpening, ML super-resolution, sharp text
  re-rendering. Open: ML detection, WebGPU with FFT moiré removal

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

| Command                | What it does                                            |
| ---------------------- | ------------------------------------------------------- |
| `npm run build`        | Typecheck and build to `dist/`                          |
| `npm run preview`      | Serve the production build                              |
| `npm test`             | Run unit tests (Vitest)                                 |
| `npm run lint`         | ESLint                                                  |
| `npm run format`       | Prettier                                                |
| `npm run check`        | Typecheck, lint, format check and tests (what CI runs)  |
| `npm run test:browser` | The whole app in Chromium with a synthetic camera       |
| `npm run eval`         | Detection benchmark on synthetic scenes and real photos |

## Browser support

The baseline is any browser with WebGL2 and `getUserMedia`: current Chrome,
Edge, Firefox and Safari on desktop and mobile. Camera controls (locking
focus, exposure and white balance) work best in Chrome on Android and
desktop. WebGPU support is planned for later features.

## License

Not yet chosen.
