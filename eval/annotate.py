# /// script
# requires-python = ">=3.10"
# dependencies = [
#     "numpy>=1.24",
#     "opencv-python-headless>=4.8",
# ]
# ///
"""Annotate eval/real/<screen>/view*.{jpg,png} by registering screen.png to
each photo: SIFT + RANSAC homography, refined with ECC, then each side moved
onto the visible lit edge where there is one. Writes <view>.json (corners in
pixel-edge coordinates, TL TR BR BL) and verification images. A letterboxed
screenshot is annotated by its content, the part to project.

Usage: uv run eval/annotate.py [photos dir] [output dir]
(defaults: eval/real and eval/out next to this script)"""
import json, sys, glob, os
import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "real")
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, "out")
os.makedirs(OUT, exist_ok=True)
cv2.setRNGSeed(0)
FLAGS = cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION  # match jpeg-js


def gray(img):
    return cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)


def sift_homography(src, dst):
    sift = cv2.SIFT_create(nfeatures=20000)
    k1, d1 = sift.detectAndCompute(src, None)
    k2, d2 = sift.detectAndCompute(dst, None)
    m = cv2.FlannBasedMatcher({"algorithm": 1, "trees": 5}, {"checks": 64}).knnMatch(d1, d2, k=2)
    good = [a for a, b in m if a.distance < 0.75 * b.distance]
    p1 = np.float32([k1[a.queryIdx].pt for a in good])
    p2 = np.float32([k2[a.trainIdx].pt for a in good])
    H, inl = cv2.findHomography(p1, p2, cv2.USAC_MAGSAC, 2.0, maxIters=20000, confidence=0.9999)
    inl = inl.ravel().astype(bool)
    res = np.linalg.norm(cv2.perspectiveTransform(p1[inl][None], H)[0] - p2[inl], axis=1)
    return H, int(inl.sum()), len(good), float(np.median(res))


def ecc_refine(src, dst, H, scale):
    """src is the screenshot resized by `scale`; H maps full screenshot -> dst."""
    S = np.diag([scale, scale, 1.0])
    W0 = (H @ np.linalg.inv(S)).astype(np.float32)
    t = cv2.GaussianBlur(src, (0, 0), 1.5).astype(np.float32) / 255
    i = cv2.GaussianBlur(dst, (0, 0), 1.5).astype(np.float32) / 255
    crit = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 200, 1e-7)
    cc, W = cv2.findTransformECC(t, i, W0, cv2.MOTION_HOMOGRAPHY, crit, None, 5)
    return W.astype(np.float64) @ S, cc


def corners_of(H, w, h, x0=0, y0=0):
    # Corners of the screenshot box [x0, w) x [y0, h) in pixel-edge coordinates,
    # moved to OpenCV centre coordinates, mapped, then shifted back to
    # pixel-edge coordinates in the photo.
    c = np.float64([[x0, y0], [w, y0], [w, h], [x0, h]]) - 0.5
    return cv2.perspectiveTransform(c[None], H)[0] + 0.5


def content_box(shot):
    """The screenshot minus any black letterbox or pillarbox bars: the part
    that should be projected, so the part whose corners we annotate."""
    g = gray(shot)
    ys = np.where(g.max(1) > 8)[0]
    xs = np.where(g.max(0) > 8)[0]
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1


def edge_offsets(g, a, b, n, reach=14):
    """Signed distance (+ = along n, outward) from the segment a-b to the
    bright-to-dark 50% crossing, at samples along it. Centre coordinates."""
    ts, offs = [], []
    s = np.arange(-reach, reach + 0.01, 0.25, dtype=np.float32)
    for t in np.linspace(0.12, 0.88, 80):
        p = a + (b - a) * t
        pts = (p[None] + s[:, None] * n[None]).astype(np.float32)
        prof = cv2.remap(g, pts[None, :, 0], pts[None, :, 1], cv2.INTER_LINEAR).ravel()
        hi, lo = np.median(prof[s < -reach / 2]), np.median(prof[s > reach / 2])
        if hi - lo < 25:
            continue  # no lit edge here (dark content, notch, letterbox)
        mid = (hi + lo) / 2
        idx = np.where((prof[:-1] >= mid) & (prof[1:] < mid))[0]
        if len(idx) == 0:
            continue
        i = idx[np.argmin(abs(s[idx]))]
        ts.append(t)
        offs.append(s[i] + 0.25 * (prof[i] - mid) / (prof[i] - prof[i + 1]))
    return np.array(ts), np.array(offs)


def edge_refine(photo, c, reach, skip=()):
    """Move each side of the quad c (pixel-edge coordinates) onto the screen's
    visible lit edge, where there is one: a homography fitted to the content
    is off by a few pixels at the screen's border (residual lens distortion),
    and the visible edge is what a detector finds. Returns the new corners and
    each side's (median shift px, samples used), or None if left alone."""
    g = gray(photo).astype(np.float32)
    q = c - 0.5
    centre = q.mean(0)
    lines, info = [], []
    for k in range(4):
        a, b = q[k], q[(k + 1) % 4]
        d = (b - a) / np.linalg.norm(b - a)
        n = np.array([d[1], -d[0]])
        if np.dot(n, (a + b) / 2 - centre) < 0:
            n = -n
        ts, offs = edge_offsets(g, a, b, n, reach)
        if k not in skip and len(ts) >= 20:
            keep = np.ones(len(ts), bool)
            for _ in range(3):  # line fit offset(t), dropping outliers
                A = np.stack([1 - ts[keep], ts[keep]], 1)
                ea, eb = np.linalg.lstsq(A, offs[keep], rcond=None)[0]
                keep = np.abs(offs - (ea * (1 - ts) + eb * ts)) < 1.5
            if keep.sum() >= 20:
                a, b = a + ea * n, b + eb * n
                info.append((round(float(np.median(offs[keep])), 2), int(keep.sum())))
                lines.append((a, b))
                continue
        info.append(None)
        lines.append((a, b))
    def cross(v, w):
        return v[0] * w[1] - v[1] * w[0]

    def meet(l1, l2):
        (p, r), (s_, u) = (l1[0], l1[1] - l1[0]), (l2[0], l2[1] - l2[0])
        return p + cross(s_ - p, u) / cross(r, u) * r
    out = np.array([meet(lines[(k + 3) % 4], lines[k]) for k in range(4)])
    return out + 0.5, info


def corner_zooms(photo, c):
    # 1/60 of photo width each side, upsampled 8x, edges toward neighbours.
    r = max(24, photo.shape[1] // 60)
    zooms = []
    for k, (x, y) in enumerate(c):
        pad = cv2.copyMakeBorder(photo, r, r, r, r, cv2.BORDER_CONSTANT)
        cx, cy = x - 0.5 + r, y - 0.5 + r
        M = np.float32([[8, 0, -(cx - r) * 8 + 3.5], [0, 8, -(cy - r) * 8 + 3.5]])
        z = cv2.warpAffine(pad, M, (16 * r, 16 * r), flags=cv2.INTER_NEAREST)
        m = 8 * r
        for nb in (c[(k + 1) % 4], c[(k + 3) % 4]):
            d = (nb - c[k]) / np.linalg.norm(nb - c[k])
            cv2.line(z, (m, m), (int(m + d[0] * 2 * m), int(m + d[1] * 2 * m)), (0, 255, 0), 1, cv2.LINE_AA)
        cv2.circle(z, (m, m), 6, (0, 0, 255), 1, cv2.LINE_AA)
        zooms.append(z)
    return zooms


rows = []
for screen_dir in sorted(glob.glob(f"{ROOT}/*/")):
    name = os.path.basename(screen_dir.rstrip("/"))
    shot = cv2.imread(f"{screen_dir}screen.png", FLAGS)
    sh, sw = shot.shape[:2]
    for photo_path in sorted(glob.glob(f"{screen_dir}view*.jpg") + glob.glob(f"{screen_dir}view*.png")):
        view = os.path.splitext(os.path.basename(photo_path))[0]
        photo = cv2.imread(photo_path, FLAGS)
        g = gray(photo)
        H0, ninl, ngood, med = sift_homography(gray(shot), g)
        c0 = corners_of(H0, sw, sh)
        # ECC at roughly the screenshot's size in the photo.
        side = np.linalg.norm(c0[1] - c0[0])
        scale = min(1.0, side / sw)
        small = cv2.resize(gray(shot), None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        H, cc = ecc_refine(small, g, H0, scale)
        x0, y0, x1, y1 = content_box(shot)
        letterboxed = (x0, y0, x1, y1) != (0, 0, sw, sh)
        ch = corners_of(H, x1, y1, x0, y0)
        delta = float(np.max(np.linalg.norm(ch - corners_of(H0, x1, y1, x0, y0), axis=1)))
        # Wide search, then a tight one. A side that is still moving on the
        # tight pass is following something other than a clean edge (notch,
        # rounded corners, blur), so it keeps the homography's line.
        skip = set()
        while True:
            c, _ = edge_refine(photo, ch, 30, skip)
            c, sides = edge_refine(photo, c, 10, skip)
            bad = {k for k, s_ in enumerate(sides) if s_ and abs(s_[0]) > 1}
            if not bad:
                break
            skip |= bad
        sides = [None if k in skip else s_ for k, s_ in enumerate(sides)]
        edge = float(np.max(np.linalg.norm(c - ch, axis=1)))
        meta = {"corners": [[round(float(x), 2), round(float(y), 2)] for x, y in c],
                "aspect": round((x1 - x0) / (y1 - y0), 4)}
        with open(f"{screen_dir}{view}.json", "w") as f:  # as Prettier lays it out
            pts = ",\n".join(f"    {json.dumps(p_)}" for p_ in meta["corners"])
            f.write(f'{{\n  "corners": [\n{pts}\n  ],\n  "aspect": {meta["aspect"]}\n}}\n')

        # Verification images.
        tag = f"{name}--{view}"
        ov = photo.copy()
        lw = max(2, photo.shape[1] // 800)
        cv2.polylines(ov, [np.int32(np.round((c - 0.5) * 16))], True, (0, 255, 0), lw, cv2.LINE_AA, shift=4)
        cv2.imwrite(f"{OUT}/{tag}-overlay.jpg", cv2.resize(ov, None, fx=1600 / photo.shape[1], fy=1600 / photo.shape[1], interpolation=cv2.INTER_AREA), [cv2.IMWRITE_JPEG_QUALITY, 88])
        zooms = corner_zooms(photo, c)
        cv2.imwrite(f"{OUT}/{tag}-corners.png", np.hstack([np.pad(z, ((4, 4), (4, 4), (0, 0)), constant_values=255) for z in zooms]))
        # Screenshot warped into the photo, for a blink comparison.
        warped = cv2.warpPerspective(shot, H, (photo.shape[1], photo.shape[0]))
        f = 1600 / photo.shape[1]
        cv2.imwrite(f"{OUT}/{tag}-warp.jpg", cv2.resize(warped, None, fx=f, fy=f, interpolation=cv2.INTER_AREA), [cv2.IMWRITE_JPEG_QUALITY, 88])
        cv2.imwrite(f"{OUT}/{tag}-photo.jpg", cv2.resize(photo, None, fx=f, fy=f, interpolation=cv2.INTER_AREA), [cv2.IMWRITE_JPEG_QUALITY, 88])
        rows.append(dict(tag=tag, name=f"{name}/{view}", inliers=ninl, matches=ngood, med=med, cc=float(cc), delta=delta, edge=edge, sides=sides, corners=meta["corners"], letterbox=letterboxed))
        print(f"{name}/{view}: {ninl}/{ngood} inliers, median residual {med:.2f}px, ECC {cc:.3f}, SIFT→ECC {delta:.2f}px, edge fit {edge:.2f}px, sides T R B L {sides}")

cards = []
for r in rows:
    how = " ".join(f"{n}:{'edge' if s_ else 'homography'}" for n, s_ in zip("TRBL", r["sides"]))
    cards.append(f"""<section><h2>{r["name"]}</h2>
<p>{r["inliers"]}/{r["matches"]} SIFT inliers · median residual {r["med"]:.2f}px · ECC {r["cc"]:.3f}
 · edge fit moved corners {r["edge"]:.1f}px · sides {how}{" · letterboxed: content annotated" if r["letterbox"] else ""}</p>
<p>corners (TL TR BR BL): {json.dumps(r["corners"])}</p>
<h3>Outline (click to blink with the warped screenshot)</h3>
<img class=o src="{r["tag"]}-overlay.jpg" data-a="{r["tag"]}-overlay.jpg" data-b="{r["tag"]}-warp.jpg">
<h3>Corners, 8× (red circle = annotated corner, green = sides)</h3>
<img src="{r["tag"]}-corners.png"></section>""")
with open(f"{OUT}/verify.html", "w") as f:
    f.write("""<!doctype html><meta charset=utf-8><title>Corner annotations</title>
<style>body{font:14px system-ui;margin:16px;background:#111;color:#ddd}img{max-width:100%;display:block}
section{margin-bottom:48px;border-top:1px solid #444}h3{font-size:13px;color:#aaa}p{color:#999;font-size:12px;margin:2px 0}.o{cursor:pointer}</style>
<h1>Corner annotations</h1>""" + "\n".join(cards) + """
<script>document.querySelectorAll('.o').forEach(i=>i.onclick=()=>{i.src=i.src.endsWith(i.dataset.a)?i.dataset.b:i.dataset.a})</script>""")
