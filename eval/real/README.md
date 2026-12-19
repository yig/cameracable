# Real photos for the detection benchmark

One folder per screen, meaning one device showing one fixed image. It holds a
lossless screenshot of what the screen showed, and the camera photos and
videos of it:

```
eval/real/keynote-present/
  screen.png          ground truth: screenshot of the shared screen
  view1a.jpg          camera photo
  view1a.json         true corners of the screen in view1a.jpg
  view1b.jpg          same camera pose as view1a (a, b, c, …)
  view1-video.mov     video from roughly the view1 pose
  view2.jpg           another camera pose
  view2.json
  view2-video.mov
```

Views with the same number share a camera pose. Names are lowercase. When a
screen was only filmed, `view<N>.png` is a frame pulled losslessly from
`view<N>-video.mov` (see below).

Each photo's sidecar JSON gives its true corners:

```json
{
  "corners": [
    [412.5, 233.0],
    [1490.0, 180.5],
    [1532.0, 905.0],
    [380.0, 860.5]
  ],
  "aspect": 1.6
}
```

- `corners`: pixel coordinates in the photo, in the order top-left,
  top-right, bottom-right, bottom-left. These are the corners of the
  displayed image, which is what `screen.png` shows, not of the bezel. If
  the content is letterboxed or pillarboxed (black bars, as in a slideshow),
  mark the content's corners: the slide, not the panel, is the right answer,
  since that is what should be projected. For rounded screens, mark the
  virtual square corner where the straight edges would meet.
- `aspect` (optional): the true width / height of that area, e.g. 1.6 for a
  16:10 laptop or 16/9 for a letterboxed slide. It is usually the aspect of
  `screen.png`, minus any bars.

PNG and JPEG photos are supported. `npm run eval` reports corner and aspect
error for every photo that has a sidecar, named `<folder>/<view>`; photos
without one, `screen.png` and the videos are skipped for now. The
screenshots are there to measure the straightened, enhanced output against
and to annotate corners by matching; the videos are for tracking over time.

## Annotating corners

`uv run eval/annotate.py` writes the sidecars for every photo (uv installs
OpenCV from the script's inline metadata). It crops any black bars off
`screen.png`, registers it to the photo (SIFT and RANSAC, refined with ECC),
then moves each side onto the screen's visible lit edge, since a homography
fitted to the content is off by a few pixels at the border (residual lens
distortion) and the visible edge is what a detector finds. Sides without a
clean edge (notch, rounded corners) keep the homography's line. Open
`eval/out/verify.html` to check the result: outlines, 8× corner zooms, and
the warped screenshot to blink against the photo.

The corners are good to a couple of pixels where the edge is straight. Where
the lens bends the screen's edges, no quad fits them exactly, and a corner
can be off by up to about 10 px when zoomed in. A phone's rounded corners are
extrapolated. Read real-photo errors under about 10 px with that in mind.

## Screens

| Folder            | Device              | Screenshot | Views                          |
| ----------------- | ------------------- | ---------- | ------------------------------ |
| `keynote-edit`    | MacBook, Keynote UI | 3024×1964  | 2 photos (3520×1986), 1 video  |
| `keynote-present` | MacBook, slideshow  | 3024×1964  | 4 photos (3520×1986), 2 videos |
| `washpost-phone`  | iPhone, portrait    | 828×1792   | 1 frame (1280×720), 1 video    |

The MacBook videos are hand-held, 1080p H.264, 1.5 to 4.5 s. The
`washpost-phone` video is from a stationary computer webcam, 720p, 1.3 s;
`view1.png` is its sharpest frame (frame 19 of 38, middle of the clip), and
the others differ from it only by a slow exposure drift. The slideshow is
letterboxed: the top and bottom of `keynote-present/screen.png` are black, and
its sidecars mark the slide (16:9), not the panel. The phone's screen has
rounded corners and a notch.

## Replaying the photos through the app

`npm run eval:real` plays each annotated photo to the app as a fake camera,
with its true corners, and scores what Present mode shows against
`screen.png` for each enhancement setting, including Sharp text. See the
"Real-photo replay" section of AGENTS.md; results go to `eval/out/replay/`.
