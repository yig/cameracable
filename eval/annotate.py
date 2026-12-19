"""Annotate eval/real/<screen>/view*.{jpg,png} by registering screen.png to
each photo: SIFT + RANSAC homography, refined with ECC, then each side moved
onto the visible lit edge where there is one. Writes <view>.json (corners in
pixel-edge coordinates, TL TR BR BL) and verification images.

Usage: python3 eval/annotate.py eval/real eval/out   (needs opencv-python)"""
import json, sys, glob, os
import cv2
import numpy as np

ROOT = sys.argv[1]
OUT = sys.argv[2]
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


def corners_of(H, w, h):
    # Screenshot pixel-edge corners in OpenCV centre coordinates, mapped, then
    # shifted back to pixel-edge coordinates in the photo.
    c = np.float64([[-0.5, -0.5], [w - 0.5, -0.5], [w - 0.5, h - 0.5], [-0.5, h - 0.5]])
    return cv2.perspectiveTransform(c[None], H)[0] + 0.5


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
        ch = corners_of(H, sw, sh)
        delta = float(np.max(np.linalg.norm(ch - c0, axis=1)))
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
                "aspect": round(sw / sh, 4)}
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
        # Where the screenshot's content stops short of its edges (letterbox),
        # also zoom the content's corners, which are visible in the photo.
        g0 = gray(shot)
        ys = np.where(g0.max(1) > 40)[0]; xs = np.where(g0.max(0) > 40)[0]
        box = np.float64([[xs.min() - .5, ys.min() - .5], [xs.max() + .5, ys.min() - .5],
                          [xs.max() + .5, ys.max() + .5], [xs.min() - .5, ys.max() + .5]])
        has_content = (xs.min(), ys.min(), xs.max(), ys.max()) != (0, 0, sw - 1, sh - 1)
        if has_content:
            cc_ = cv2.perspectiveTransform(box[None], H)[0] + 0.5
            cz = corner_zooms(photo, cc_)
            cv2.imwrite(f"{OUT}/{tag}-content.png", np.hstack([np.pad(z, ((4, 4), (4, 4), (0, 0)), constant_values=255) for z in cz]))
        cv2.imwrite(f"{OUT}/{tag}-corners.png", np.hstack([np.pad(z, ((4, 4), (4, 4), (0, 0)), constant_values=255) for z in zooms]))
        # Screenshot warped into the photo, for a blink comparison.
        warped = cv2.warpPerspective(shot, H, (photo.shape[1], photo.shape[0]))
        f = 1600 / photo.shape[1]
        cv2.imwrite(f"{OUT}/{tag}-warp.jpg", cv2.resize(warped, None, fx=f, fy=f, interpolation=cv2.INTER_AREA), [cv2.IMWRITE_JPEG_QUALITY, 88])
        cv2.imwrite(f"{OUT}/{tag}-photo.jpg", cv2.resize(photo, None, fx=f, fy=f, interpolation=cv2.INTER_AREA), [cv2.IMWRITE_JPEG_QUALITY, 88])
        rows.append(dict(tag=tag, name=f"{name}/{view}", inliers=ninl, matches=ngood, med=med, cc=float(cc), delta=delta, edge=edge, sides=sides, corners=meta["corners"], content=bool(has_content)))
        print(f"{name}/{view}: {ninl}/{ngood} inliers, median residual {med:.2f}px, ECC {cc:.3f}, SIFT→ECC {delta:.2f}px, edge fit {edge:.2f}px, sides T R B L {sides}")

json.dump(rows, open(f"{OUT}/rows.json", "w"), indent=1)
