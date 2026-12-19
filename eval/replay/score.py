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

Colour is scored separately: mean CIE76 ΔE between the shown image and the
truth, both shrunk 16× (so alignment error hardly matters), with no fitting.
It shows whether white balance and levels match the real screen. Shrinking
blurs text into the background, so tone is scored too: the mean difference
in L* between the brightness histograms (1st to 99th percentile) of the
shown image and the truth. It needs no alignment and sees whether text is
as dark and background as light as on the real screen.

Usage: uv run eval/replay/score.py"""
import json, os
import numpy as np
from numpy.lib.stride_tricks import sliding_window_view as windows
from PIL import Image, ImageDraw, ImageFont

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


def srgb_to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def lab(im):
    rgb = srgb_to_linear(np.asarray(im.convert('RGB'), np.float64) / 255)
    m = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]])
    xyz = rgb @ m.T / np.array([0.9505, 1, 1.089])
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


def delta_e(shown, truth):
    size = (max(1, shown.width // 16), max(1, shown.height // 16))
    return float(np.linalg.norm(lab(shown.resize(size, Image.BOX)) - lab(truth.resize(size, Image.BOX)), axis=-1).mean())


def lstar(im):
    y = srgb_to_linear(np.asarray(im.convert('RGB'), np.float64) / 255) @ np.array([0.2126, 0.7152, 0.0722])
    return np.where(y > 0.008856, 116 * np.cbrt(y) - 16, 903.3 * y)


def tone_error(shown, truth):
    q = np.linspace(0.01, 0.99, 99)
    return float(np.abs(np.quantile(lstar(shown), q) - np.quantile(lstar(truth), q)).mean())


def font(size, bold=False):
    for name in (['DejaVuSans-Bold.ttf', 'Arial Bold.ttf', 'arialbd.ttf'] if bold else ['DejaVuSans.ttf', 'Arial.ttf', 'arial.ttf']):
        for d in ('', '/usr/share/fonts/truetype/dejavu/', '/Library/Fonts/', '/System/Library/Fonts/Supplemental/'):
            try:
                return ImageFont.truetype(d + name, size)
            except OSError:
                pass
    return ImageFont.load_default()


def sheet(panels, overview, crop, path, zoom=2):
    """Labelled grid: each setting's crop zoomed (nearest), then where the crop is."""
    w, h = (crop[2] - crop[0]) * zoom, (crop[3] - crop[1]) * zoom
    pad, lab_h, cols = 12, 62, 3
    rows = (len(panels) + 1 + cols - 1) // cols
    out = Image.new('RGB', (cols * (w + pad) + pad, rows * (lab_h + h + pad) + pad), 'white')
    d = ImageDraw.Draw(out)
    big, small = font(22, True), font(18)
    for i, (title, sub, im) in enumerate(panels + [('Where the crop is', '', None)]):
        x, y = pad + (i % cols) * (w + pad), pad + (i // cols) * (lab_h + h + pad)
        d.text((x, y), title, fill='black', font=big)
        d.text((x, y + 30), sub, fill=(90, 90, 90), font=small)
        if im is None:
            r = w / overview.width
            t = overview.resize((w, round(overview.height * r)), Image.LANCZOS)
            ImageDraw.Draw(t).rectangle([crop[0] * r, crop[1] * r, crop[2] * r, crop[3] * r], outline='red', width=3)
            out.paste(t, (x, y + lab_h))
        else:
            out.paste(im.crop(crop).resize((w, h), Image.NEAREST), (x, y + lab_h))
    out.save(path)


def ssim(a, b, k=7):
    A, B = windows(a, (k, k))[::3, ::3], windows(b, (k, k))[::3, ::3]
    ma, mb = A.mean((2, 3)), B.mean((2, 3))
    va, vb = A.var((2, 3)), B.var((2, 3))
    cov = ((A - ma[..., None, None]) * (B - mb[..., None, None])).mean((2, 3))
    c1, c2 = 0.01 ** 2, 0.03 ** 2
    return float((((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma ** 2 + mb ** 2 + c1) * (va + vb + c2))).mean())


def detail_crop(g, w=480, h=300):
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
colour = ['', '## Colour', '', 'Mean ΔE (CIE76) against the truth at 1/16 size, no fitting (white balance and levels), then tone: mean L* difference between the brightness histograms (text and background levels). Lower is better; about 2 is barely visible.', '',
          '| photo | ' + ' | '.join(LABELS[t] for t in TAGS) + ' |', '|---|' + '---|' * len(TAGS)]
notes = []
for r in report['results']:
    name = r['name']
    truth = Image.open(os.path.join(OUT, f'{name}_truth.png'))
    box, cells, crops, des, panels = None, [], [], [], []
    for tag in TAGS:
        path = os.path.join(OUT, f'{name}_{tag}.png')
        if not os.path.exists(path):
            cells.append('–')
            des.append('–')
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
        psnr, sim = 10 * np.log10(1 / ((a - g) ** 2).mean()), ssim(a, g)
        shown = shot.crop(box)
        de, tone = delta_e(shown, truth_rgb), tone_error(shown, truth_rgb)
        cells.append(f'{psnr:.2f} / {sim:.3f}')
        des.append(f'{de:.1f} / {tone:.1f}')
        panels.append((LABELS[tag].capitalize(), f'PSNR {psnr:.2f} dB  SSIM {sim:.3f}  ΔE {de:.1f}  tone {tone:.1f}', shown))
    panels.append(('Ground truth', 'reference', truth_rgb))
    sheet(panels, panels[0][2], crop, os.path.join(OUT, f'{name}_compare.png'))
    lines.append(f'| {name} | ' + ' | '.join(cells) + ' |')
    colour.append(f'| {name} | ' + ' | '.join(des) + ' |')
    notes.append(f"- **{name}**: {r.get('sharpText')} ({r.get('sharpTextSeconds', 0):.1f} s)" + (f"; page errors: {r['errors']}" if r.get('errors') else ''))
lines += colour + ['', '## Sharp text', '', *notes, '',
          'Comparison images: `<photo>_compare.png`, each setting and the ground truth cropped where the truth has the most detail, '
          'shown at 2× without smoothing, with scores.', '']
open(os.path.join(OUT, 'report.md'), 'w').write('\n'.join(lines))
print('\n'.join(lines))
