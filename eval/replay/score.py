# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy>=1.24", "pillow>=10.0"]
# ///
"""Score the replay screenshots (run.mjs) against the ground-truth screenshots
and write eval/out/replay/report.md plus a comparison image per photo.

Brightness (luma) only. The shown image is found as the non-black area; each
64 px tile may shift up to 4 px to absorb annotation and lens error, then a
gain and offset are fitted, since camera colour is not what is measured.
Compare settings with each other, not with an absolute target.

Usage: uv run eval/replay/score.py"""
import json, os
import numpy as np
from numpy.lib.stride_tricks import sliding_window_view as windows
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'out', 'replay')
TAGS = ['raw', 'sharpen', 'sr', 'sharptext']
LABELS = {'raw': 'no enhancement', 'sharpen': 'enhanced, sharpen', 'sr': 'enhanced, super-resolution', 'sharptext': 'super-resolution + sharp text'}


def luma(im):
    return np.asarray(im.convert('RGB'), np.float32) @ np.array([0.2126, 0.7152, 0.0722], np.float32) / 255


def shown_box(a):
    rows = np.where(a.mean(1) > 0.04)[0]
    cols = np.where(a.mean(0) > 0.04)[0]
    return cols[0], rows[0], cols[-1] + 1, rows[-1] + 1


def align(a, g, tile=64, r=4):
    out = np.zeros_like(g)
    ap = np.pad(a, r, mode='edge')
    for y in range(0, g.shape[0], tile):
        for x in range(0, g.shape[1], tile):
            t = g[y:y + tile, x:x + tile] - g[y:y + tile, x:x + tile].mean()
            best = None
            for dy in range(-r, r + 1):
                for dx in range(-r, r + 1):
                    c = ap[y + r + dy:y + r + dy + t.shape[0], x + r + dx:x + r + dx + t.shape[1]]
                    e = ((c - c.mean() - t) ** 2).mean()
                    if best is None or e < best[0]:
                        best = (e, c)
            out[y:y + tile, x:x + tile] = best[1]
    return out


def ssim(a, b, k=7):
    A, B = windows(a, (k, k))[::3, ::3], windows(b, (k, k))[::3, ::3]
    ma, mb = A.mean((2, 3)), B.mean((2, 3))
    va, vb = A.var((2, 3)), B.var((2, 3))
    cov = ((A - ma[..., None, None]) * (B - mb[..., None, None])).mean((2, 3))
    c1, c2 = 0.01 ** 2, 0.03 ** 2
    return float((((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma ** 2 + mb ** 2 + c1) * (va + vb + c2))).mean())


def detail_crop(g, w=480, h=270):
    """The crop with the most fine detail (text) in the ground truth."""
    gy, gx = np.abs(np.diff(g, axis=0))[:, :-1], np.abs(np.diff(g, axis=1))[:-1]
    e = gy + gx
    best = (0, 0, -1.0)
    for y in range(0, max(1, g.shape[0] - h), h // 3):
        for x in range(0, max(1, g.shape[1] - w), w // 3):
            s = float(e[y:y + h, x:x + w].sum())
            if s > best[2]:
                best = (x, y, s)
    return best[0], best[1], best[0] + w, best[1] + h


report = json.load(open(os.path.join(OUT, 'results.json')))
lines = ['# Real-photo replay', '', f"Projector size {report['size'][0]}×{report['size'][1]}, browser {report['results'][0]['browser'] if report['results'] else '?'}.", '',
         'Luma PSNR (dB) and SSIM against the ground-truth screenshot, after per-tile alignment and a gain/offset fit. Higher is better; compare columns within a row.', '',
         '| photo | ' + ' | '.join(LABELS[t] for t in TAGS) + ' |', '|---|' + '---|' * len(TAGS)]
notes = []
for r in report['results']:
    name = r['name']
    truth = Image.open(os.path.join(OUT, f'{name}_truth.png'))
    box, cells, crops = None, [], []
    for tag in TAGS:
        path = os.path.join(OUT, f'{name}_{tag}.png')
        if not os.path.exists(path):
            cells.append('–')
            continue
        shot = Image.open(path).convert('RGB')
        s = luma(shot)
        if box is None:
            box = shown_box(s)
            x0, y0, x1, y1 = box
            truth_rgb = truth.convert('RGB').resize((x1 - x0, y1 - y0), Image.LANCZOS)
            g = luma(truth_rgb)
            crop = detail_crop(g)
        x0, y0, x1, y1 = box
        a = align(s[y0:y1, x0:x1], g)
        k = np.linalg.lstsq(np.stack([a.ravel(), np.ones(a.size)], 1), g.ravel(), rcond=None)[0]
        a = np.clip(a * k[0] + k[1], 0, 1)
        cells.append(f'{10 * np.log10(1 / ((a - g) ** 2).mean()):.2f} / {ssim(a, g):.3f}')
        crops.append(shot.crop((x0 + crop[0], y0 + crop[1], x0 + crop[2], y0 + crop[3])))
    crops.append(truth_rgb.crop(crop))
    w, h = crops[0].size
    sheet = Image.new('RGB', (w * 2 + 8, h * ((len(crops) + 1) // 2) + 8 * ((len(crops) - 1) // 2)), (255, 0, 0))
    for i, c in enumerate(crops):
        sheet.paste(c, ((i % 2) * (w + 8), (i // 2) * (h + 8)))
    sheet.save(os.path.join(OUT, f'{name}_compare.png'))
    lines.append(f'| {name} | ' + ' | '.join(cells) + ' |')
    notes.append(f"- **{name}**: {r.get('sharpText')} ({r.get('sharpTextSeconds', 0):.1f} s)" + (f"; page errors: {r['errors']}" if r.get('errors') else ''))
lines += ['', '## Sharp text', '', *notes, '',
          'Comparison images: `<photo>_compare.png`, cropped where the truth has the most detail: '
          + ', '.join(LABELS[t] for t in TAGS) + ', then the ground truth (left to right, top to bottom).', '']
open(os.path.join(OUT, 'report.md'), 'w').write('\n'.join(lines))
print('\n'.join(lines))
