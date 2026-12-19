# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy>=1.24", "pillow>=10.0"]
# ///
"""Turn each annotated real photo (eval/real/<screen>/<view>.{jpg,png} with
<view>.json) into a still fake-camera clip for Chrome, plus its true corners
normalized to 0..1 and the ground-truth screenshot with any black bars cropped.

Usage: uv run eval/replay/prepare.py   (writes eval/out/replay/)"""
import glob, json, os
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
REAL = os.path.join(HERE, '..', 'real')
OUT = os.path.join(HERE, '..', 'out', 'replay')
os.makedirs(OUT, exist_ok=True)

cases = []
for sidecar in sorted(glob.glob(os.path.join(REAL, '*', 'view*.json'))):
    folder = os.path.basename(os.path.dirname(sidecar))
    view = os.path.basename(sidecar)[:-5]
    photos = [p for ext in ('jpg', 'png') for p in glob.glob(os.path.join(REAL, folder, f'{view}.{ext}'))]
    if not photos:
        continue
    im = Image.open(photos[0]).convert('RGB')
    W, H = im.size
    # Phone cameras stream at most 1920 wide; 4:2:0 needs even sizes.
    s = min(1.0, 1920 / W)
    w, h = int(round(W * s)) // 2 * 2, int(round(H * s)) // 2 * 2
    im = im.resize((w, h), Image.LANCZOS)
    corners = json.load(open(sidecar))['corners']
    name = f'{folder}_{view}'
    y, u, v = im.convert('YCbCr').split()
    frame = b'FRAME\n' + y.tobytes() + u.resize((w // 2, h // 2), Image.BOX).tobytes() + v.resize((w // 2, h // 2), Image.BOX).tobytes()
    with open(os.path.join(OUT, f'{name}.y4m'), 'wb') as f:
        f.write(b'YUV4MPEG2 W%d H%d F5:1 Ip A1:1 C420jpeg\n' % (w, h))
        f.write(frame * 5)
    gt = np.asarray(Image.open(os.path.join(REAL, folder, 'screen.png')).convert('RGB'))
    rows = np.where(gt.mean(axis=(1, 2)) > 8)[0]
    cols = np.where(gt.mean(axis=(0, 2)) > 8)[0]
    Image.fromarray(gt[rows[0]:rows[-1] + 1, cols[0]:cols[-1] + 1]).save(os.path.join(OUT, f'{name}_truth.png'))
    cases.append({'name': name, 'corners': ','.join(f'{x / W:.6f},{y / H:.6f}' for x, y in corners)})
    print(name, f'{w}x{h}')
json.dump(cases, open(os.path.join(OUT, 'cases.json'), 'w'), indent=1)
