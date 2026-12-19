# Synthetic "screens" (slides, documents, UI) as ground-truth high-resolution
# images for training the super-resolution model. Fonts come from fonts.txt
# (one font file path per line; see README.md).
import random, sys, numpy as np
from PIL import Image, ImageDraw, ImageFont
def usable(path):
    # Text fonts only: emoji, symbol, math, phonetic (IPA) and CJK fonts make
    # poor screen text, and bitmap emoji fonts cannot be drawn at any size.
    if any(k in path.lower() for k in ('emoji', 'symbol', 'math', 'ipa', 'cjk')):
        return False
    try:
        ImageFont.truetype(path, 17)
        return True
    except OSError:
        return False
fonts = sorted(p for p in {l.strip() for l in open('fonts.txt')} if p and usable(p))
words = """the quick brown fox jumps over lazy dog revenue quarterly review results project timeline budget design data model user interface 2024 2025 Q1 Q2 Q3 growth 12% 45% $1,200 total summary next steps agenda""".split()
def text_line(r):
    return ' '.join(r.choice(words) for _ in range(r.randint(2, 9)))
def screen(seed, W=1024, H=640):
    r = random.Random(seed)
    dark = r.random() < 0.3
    bg = tuple(r.randint(0, 40) for _ in range(3)) if dark else tuple(r.randint(215, 255) for _ in range(3))
    im = Image.new('RGB', (W, H), bg); d = ImageDraw.Draw(im)
    for _ in range(r.randint(0, 5)):  # boxes, bars, panels
        x0, y0 = r.randint(0, W), r.randint(0, H)
        col = tuple(r.randint(0, 255) for _ in range(3))
        d.rectangle([x0, y0, x0 + r.randint(20, 400), y0 + r.randint(10, 200)], fill=col if r.random() < .7 else None, outline=col, width=r.randint(1, 4))
    for _ in range(r.randint(0, 6)):  # lines
        col = tuple(r.randint(0, 255) for _ in range(3))
        d.line([r.randint(0, W), r.randint(0, H), r.randint(0, W), r.randint(0, H)], fill=col, width=r.randint(1, 3))
    y = r.randint(0, 40)
    while y < H:
        size = int(r.choice([9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 36, 48]) * r.uniform(0.9, 1.1))
        font = ImageFont.truetype(r.choice(fonts), size)
        if dark: col = tuple(r.randint(170, 255) for _ in range(3))
        else: col = tuple(r.randint(0, 90) for _ in range(3))
        if r.random() < .2: col = tuple(r.randint(0, 255) for _ in range(3))
        d.text((r.randint(0, 200), y), text_line(r), font=font, fill=col)
        y += int(size * r.uniform(1.2, 2.2))
    return im
if __name__ == '__main__':
    # python gen.py COUNT OUT.npy [FIRST_SEED]: 24 random 96×96 crops per screen
    n, path = int(sys.argv[1]), sys.argv[2]
    first = int(sys.argv[3]) if len(sys.argv) > 3 else 0
    random.seed(first)
    out = []
    for s in range(first, first + n):
        im = np.asarray(screen(s))
        for _ in range(24):
            y, x = random.randint(0, im.shape[0] - 96), random.randint(0, im.shape[1] - 96)
            out.append(im[y:y + 96, x:x + 96])
    np.save(path, np.stack(out))
    print(len(out))
