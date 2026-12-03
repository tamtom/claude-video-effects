# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "opencv-contrib-python==4.11.0.86",
#   "numpy>=1.26,<2",
# ]
# ///
"""Track one object (for example a mic in the hand) for locked-on.

    uv run py/track-object.py <base.webm> --seed <s> --box x,y,w,h [--seed <s> --box …] [--until <s>] --out object.json

Each seed box is in video px at the seed time (seconds of the clip). A CSRT
tracker starts at each seed and runs to the next seed or to --until. Give a
new seed where the object comes back into the frame. Gaps are filled by a
straight line between the good boxes, then the track is smoothed. object.json
has one box for each frame of the clip: {x, y, w, h} (the centre and the size)
and found (false in a gap).
"""
from __future__ import annotations

import argparse
import json
import subprocess

import cv2
import numpy as np


def probe(path: str):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height,r_frame_rate", "-of", "json", path],
        capture_output=True, check=True, text=True,
    ).stdout
    s = json.loads(out)["streams"][0]
    n, d = s["r_frame_rate"].split("/")
    return s["width"], s["height"], float(n) / float(d or 1)


def frames(path: str, w: int, h: int):
    p = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-c:v", "libvpx-vp9", "-i", path, "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
        stdout=subprocess.PIPE,
    )
    size = w * h * 3
    while True:
        buf = p.stdout.read(size)
        if len(buf) < size:
            break
        yield np.frombuffer(buf, np.uint8).reshape(h, w, 3)
    p.wait()


def hist(img: np.ndarray, box) -> np.ndarray | None:
    """The hue-saturation histogram of a box (a colour fingerprint of the object)."""
    h, w = img.shape[:2]
    x, y, bw, bh = (int(round(v)) for v in box)
    x0, y0, x1, y1 = max(0, x), max(0, y), min(w, x + bw), min(h, y + bh)
    if x1 - x0 < 4 or y1 - y0 < 4:
        return None
    hsv = cv2.cvtColor(img[y0:y1, x0:x1], cv2.COLOR_BGR2HSV)
    hs = cv2.calcHist([hsv], [0, 1], None, [16, 8], [0, 180, 0, 256])
    return cv2.normalize(hs, hs).flatten()


def inside(box, w: int, h: int) -> float:
    """The part of the box (0 to 1) that is inside the frame."""
    x, y, bw, bh = box
    ix = max(0.0, min(w, x + bw) - max(0.0, x))
    iy = max(0.0, min(h, y + bh) - max(0.0, y))
    return (ix * iy) / max(1.0, bw * bh)


# The object is lost when less than this part of the box is in the frame, or
# when its colours are too far from the seed (Bhattacharyya distance).
MIN_INSIDE = 0.6
MAX_COLOR_DISTANCE = 0.55


def smooth(xs: np.ndarray, sigma: float) -> np.ndarray:
    r = max(1, int(sigma * 3))
    k = np.exp(-(np.arange(-r, r + 1) ** 2) / (2 * sigma * sigma))
    k /= k.sum()
    pad = np.pad(xs, (r, r), mode="edge")
    return np.convolve(pad, k, mode="valid")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("--seed", type=float, action="append", required=True)
    ap.add_argument("--box", action="append", required=True)
    ap.add_argument("--until", type=float)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()

    W, H, fps = probe(a.video)
    seeds = {round(t * fps): tuple(int(float(v)) for v in b.split(",")) for t, b in zip(a.seed, a.box)}
    seed_f = min(seeds)
    box = seeds[seed_f]
    until_f = round(a.until * fps) if a.until else None
    # Track on a half-size image: faster, and steadier on a small dark object.
    s = 0.5
    tracker = None
    ref = None
    boxes = []
    found = []
    for i, img in enumerate(frames(a.video, W, H)):
        small = cv2.resize(img, (int(W * s), int(H * s)), interpolation=cv2.INTER_AREA)
        if i in seeds:
            tracker = cv2.TrackerCSRT_create()
            tracker.init(small, tuple(int(v * s) for v in seeds[i]))
            ref = hist(small, tuple(v * s for v in seeds[i]))
            boxes.append(seeds[i])
            found.append(True)
            continue
        if tracker is None or (until_f is not None and i > until_f):
            boxes.append(None)
            found.append(False)
            continue
        ok, b = tracker.update(small)
        if ok:
            # CSRT seldom says "lost". Check the box: in the frame, and the same colours.
            sh, sw = small.shape[:2]
            cur = hist(small, b)
            far = ref is not None and (cur is None or cv2.compareHist(ref, cur, cv2.HISTCMP_BHATTACHARYYA) > MAX_COLOR_DISTANCE)
            ok = inside(b, sw, sh) >= MIN_INSIDE and not far
        if ok:
            boxes.append(tuple(v / s for v in b))
            found.append(True)
        else:
            boxes.append(None)
            found.append(False)
    n = len(boxes)
    # A straight line over the gaps. Hold the first and the last good box at the ends.
    good = [i for i, b in enumerate(boxes) if b is not None]
    arr = np.zeros((n, 4))
    for k in range(4):
        arr[:, k] = np.interp(np.arange(n), good, [boxes[i][k] for i in good])
    cx = smooth(arr[:, 0] + arr[:, 2] / 2, 1.5)
    cy = smooth(arr[:, 1] + arr[:, 3] / 2, 1.5)
    bw = smooth(arr[:, 2], 4)
    bh = smooth(arr[:, 3], 4)
    out = {
        "version": 1, "fps": fps, "width": W, "height": H,
        "seed": {"time": a.seed, "box": list(box)},
        "frames": [
            {"x": round(float(cx[i]), 1), "y": round(float(cy[i]), 1), "w": round(float(bw[i]), 1),
             "h": round(float(bh[i]), 1), "found": bool(found[i])}
            for i in range(n)
        ],
    }
    with open(a.out, "w") as f:
        json.dump(out, f)
    lost = sum(1 for i in range(seed_f, until_f or n) if i < n and not found[i])
    print(f"track: {n} frames, seed frame {seed_f}, lost {lost} frames after the seed. Wrote {a.out}")


if __name__ == "__main__":
    main()
