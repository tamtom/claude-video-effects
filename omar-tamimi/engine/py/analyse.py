# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "mediapipe==0.10.21",
#   "numpy>=1.26,<2",
# ]
# ///
"""Analyse one prepared range for the effects in src/effects/.

    uv run scripts/analyse.py <prepared dir> [--source <clip.mp4>] [--plate <empty-room clip>]
                              [--test-plate] [--only face,outline,snaps,scene,plate]

It reads base.webm and foreground.webm from <prepared dir> and writes:
  face.json     the face box, 6 key points, the head angles, and a detector score
                for each frame (MediaPipe Face Landmarker + Face Detector), smoothed
  outline.json  the outline of the person for each frame (from the matte alpha),
                as a fixed number of points that start at the top of the head
  events.json   the finger snaps in the audio (sharp, short, high transients)
  scene.json    the mean colour of the room and of the person
  plate.png     the empty room ("clean plate"):
                  --plate <clip>  the median of a 2 s recording of the empty room
                  --test-plate    a rough plate made from the clip itself (for tests only)

lib/prep.mjs runs this script with --only. You can also run it alone.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np

from models import model_path

OUTLINE_POINTS = 320
# The outline is found on a half-size alpha image.
OUTLINE_SCALE = 2


def log(*a):
    print("analyse:", *a, flush=True)




def probe(path: Path) -> dict:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height,r_frame_rate", "-of", "json", str(path)],
        check=True, capture_output=True,
    ).stdout
    s = json.loads(out)["streams"][0]
    num, den = (int(x) for x in s["r_frame_rate"].split("/"))
    return {"width": s["width"], "height": s["height"], "fps": num / (den or 1)}


def frames(path: Path, w: int, h: int, pix: str, vf: str = "", alpha: bool = False):
    """Yield the frames of a video as numpy arrays, one at a time."""
    ch = {"gray": 1, "rgb24": 3}[pix]
    args = ["ffmpeg", "-v", "error"]
    if alpha:
        args += ["-c:v", "libvpx-vp9"]  # the native VP9 decoder drops the alpha
    filt = (vf + "," if vf else "") + f"scale={w}:{h}:flags=area"
    args += ["-i", str(path), "-vf", filt, "-f", "rawvideo", "-pix_fmt", pix, "-"]
    p = subprocess.Popen(args, stdout=subprocess.PIPE)
    size = w * h * ch
    try:
        while True:
            buf = p.stdout.read(size)
            if len(buf) < size:
                break
            a = np.frombuffer(buf, np.uint8)
            yield a.reshape(h, w) if ch == 1 else a.reshape(h, w, ch)
    finally:
        p.stdout.close()
        p.wait()


def gauss_smooth(values: np.ndarray, sigma: float) -> np.ndarray:
    """Zero-phase Gaussian smoothing along axis 0 (the clip is offline, so no lag)."""
    if sigma <= 0 or len(values) < 2:
        return values
    r = max(1, int(math.ceil(sigma * 3)))
    k = np.exp(-(np.arange(-r, r + 1) ** 2) / (2 * sigma * sigma))
    k /= k.sum()
    pad = np.concatenate([np.repeat(values[:1], r, 0), values, np.repeat(values[-1:], r, 0)])
    out = np.zeros_like(values, dtype=np.float64)
    for i, wgt in enumerate(k):
        out += wgt * pad[i : i + len(values)]
    return out


def fill_gaps(values: np.ndarray, found: np.ndarray) -> np.ndarray:
    """Linear interpolation over frames with no face. The ends hold the nearest value."""
    if found.all() or not found.any():
        return values
    idx = np.arange(len(values))
    out = values.copy()
    for c in range(values.shape[1]):
        out[:, c] = np.interp(idx, idx[found], values[found, c])
    return out


# ---------------------------------------------------------------- face

KEY_POINTS = {
    "leftEye": 468,   # the iris centre of the left eye of the person (image right)
    "rightEye": 473,
    "nose": 1,
    "mouth": 13,
    "chin": 152,
    "forehead": 10,
}


def euler_from_matrix(m: np.ndarray) -> tuple[float, float, float]:
    """Yaw, pitch, and roll in degrees from the face transformation matrix."""
    r = m[:3, :3]
    sy = math.hypot(r[0, 0], r[1, 0])
    pitch = math.degrees(math.atan2(r[2, 1], r[2, 2]))
    yaw = math.degrees(math.atan2(-r[2, 0], sy))
    roll = math.degrees(math.atan2(r[1, 0], r[0, 0]))
    return yaw, pitch, roll


def track_face(prep: Path, info: dict) -> dict:
    import mediapipe as mp
    from mediapipe.tasks.python import BaseOptions, vision

    W, H, fps = info["width"], info["height"], info["fps"]
    # 720 px wide is enough for a face that fills a tenth of the frame.
    aw = min(W, 720)
    ah = int(round(H * aw / W / 2) * 2)
    lm = vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(
        base_options=BaseOptions(model_asset_path=model_path("face_landmarker.task")),
        running_mode=vision.RunningMode.VIDEO,
        num_faces=1,
        output_facial_transformation_matrixes=True,
    ))
    det = vision.FaceDetector.create_from_options(vision.FaceDetectorOptions(
        base_options=BaseOptions(model_asset_path=model_path("blaze_face_short_range.tflite")),
        running_mode=vision.RunningMode.VIDEO,
        min_detection_confidence=0.3,
    ))
    names = list(KEY_POINTS)
    rows, found, scores = [], [], []
    for i, rgb in enumerate(frames(prep / "base.webm", aw, ah, "rgb24")):
        ts = int(round(i * 1000 / fps))
        img = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb))
        res = lm.detect_for_video(img, ts)
        d = det.detect_for_video(img, ts)
        score = max((x.categories[0].score for x in d.detections), default=0.0)
        if res.face_landmarks:
            pts = np.array([[p.x * W, p.y * H] for p in res.face_landmarks[0]])
            x0, y0 = pts.min(0)
            x1, y1 = pts.max(0)
            yaw, pitch, roll = euler_from_matrix(np.array(res.facial_transformation_matrixes[0]))
            row = [(x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, yaw, pitch, roll]
            for n in names:
                row += list(pts[KEY_POINTS[n]])
            rows.append(row)
            found.append(True)
        else:
            rows.append([0.0] * (7 + 2 * len(names)))
            found.append(False)
        scores.append(score)
    lm.close()
    det.close()

    data = np.array(rows, dtype=np.float64)
    found_a = np.array(found)
    if not found_a.any():
        log("face: no face found in any frame")
    data = fill_gaps(data, found_a)
    # Position: a light smooth (σ ≈ 0.07 s), so the brackets stay on the face
    # but do not jitter. Size and angles change slowly: a stronger smooth.
    s_pos = max(1.0, fps * 0.07)
    s_size = max(1.0, fps * 0.2)
    sm = data.copy()
    sm[:, 0:2] = gauss_smooth(data[:, 0:2], s_pos)
    sm[:, 2:4] = gauss_smooth(data[:, 2:4], s_size)
    sm[:, 4:7] = gauss_smooth(data[:, 4:7], s_size)
    sm[:, 7:] = gauss_smooth(data[:, 7:], s_pos)
    sc = gauss_smooth(np.array(scores, dtype=np.float64)[:, None], s_size)[:, 0]

    out = []
    for i in range(len(sm)):
        r = sm[i]
        f = {
            "found": bool(found_a[i]),
            "score": round(float(sc[i]), 3),
            "x": round(r[0], 1), "y": round(r[1], 1), "w": round(r[2], 1), "h": round(r[3], 1),
            "yaw": round(r[4], 1), "pitch": round(r[5], 1), "roll": round(r[6], 1),
            "points": {n: [round(r[7 + 2 * k], 1), round(r[8 + 2 * k], 1)] for k, n in enumerate(names)},
        }
        out.append(f)
    hits = int(found_a.sum())
    log(f"face: {hits} of {len(out)} frames, mean score {np.mean(scores):.3f}")
    return {"version": 1, "model": "mediapipe face_landmarker + blaze_face_short_range",
            "fps": fps, "width": W, "height": H, "frames": out}


# ---------------------------------------------------------------- alpha (outline, scene, plate)

def load_alpha(prep: Path, info: dict, scale: int):
    w, h = info["width"] // scale, info["height"] // scale
    return w, h, frames(prep / "foreground.webm", w, h, "gray", vf="alphaextract", alpha=True)


def resample_closed(pts: np.ndarray, n: int) -> np.ndarray:
    seg = np.diff(np.vstack([pts, pts[:1]]), axis=0)
    d = np.hypot(seg[:, 0], seg[:, 1])
    cum = np.concatenate([[0], np.cumsum(d)])
    total = cum[-1]
    t = np.linspace(0, total, n, endpoint=False)
    closed = np.vstack([pts, pts[:1]])
    x = np.interp(t, cum, closed[:, 0])
    y = np.interp(t, cum, closed[:, 1])
    return np.stack([x, y], 1)


def outline(prep: Path, info: dict) -> dict:
    W, H, fps = info["width"], info["height"], info["fps"]
    w, h, it = load_alpha(prep, info, OUTLINE_SCALE)
    pad = 16  # replicate the edges: the outline then runs outside the frame at the borders
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    polys, empty = [], []
    for a in it:
        m = cv2.copyMakeBorder(a, pad, pad, pad, pad, cv2.BORDER_REPLICATE)
        m = (cv2.GaussianBlur(m, (5, 5), 0) > 127).astype(np.uint8)
        m = cv2.morphologyEx(m, cv2.MORPH_OPEN, kernel)
        cs, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        if not cs:
            polys.append(None)
            empty.append(True)
            continue
        c = max(cs, key=cv2.contourArea)[:, 0, :].astype(np.float64)
        # Clockwise on screen (y down) for every frame.
        x, y = c[:, 0], c[:, 1]
        area = 0.5 * np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y)
        if area < 0:
            c = c[::-1]
        # Start at the top of the head: the highest point near the centre of
        # the top part of the silhouette. Then point i is the same body part in
        # every frame, and the points can be smoothed over time.
        top = c[:, 1].min()
        band = c[c[:, 1] < top + 0.04 * h]
        cx = band[:, 0].mean()
        near = np.where(c[:, 1] < top + 0.06 * h)[0]
        start = near[np.argmin(np.abs(c[near, 0] - cx))]
        c = np.roll(c, -start, axis=0)
        r = resample_closed(c, OUTLINE_POINTS)
        r = (r - pad) * OUTLINE_SCALE
        polys.append(r)
        empty.append(False)
    good = next((p for p in polys if p is not None), None)
    if good is None:
        log("outline: no person in any frame")
        good = np.zeros((OUTLINE_POINTS, 2))
    filled, last = [], good
    for p in polys:
        last = p if p is not None else last
        filled.append(last)
    arr = np.stack(filled)  # frames × points × 2
    flat = arr.reshape(len(arr), -1)
    flat = gauss_smooth(flat, max(1.0, fps * 0.05))
    arr = flat.reshape(arr.shape)
    log(f"outline: {len(arr)} frames, {OUTLINE_POINTS} points each")
    return {
        "version": 1, "fps": fps, "width": W, "height": H, "points": OUTLINE_POINTS,
        "frames": [[int(round(v)) for v in f.reshape(-1)] for f in arr],
        "empty": [i for i, e in enumerate(empty) if e],
    }


def scene(prep: Path, info: dict) -> dict:
    """The mean colour of the room and of the person, on 12 frames."""
    W, H = info["width"], info["height"]
    w, h = W // 8, H // 8
    alphas = list(load_alpha(prep, info, 8)[2])
    rgbs = list(frames(prep / "base.webm", w, h, "rgb24"))
    n = min(len(alphas), len(rgbs))
    pick = np.linspace(0, n - 1, min(12, n)).astype(int)
    room, person, light = [], [], []
    for i in pick:
        a = alphas[i].astype(np.float64) / 255
        c = rgbs[i].astype(np.float64)
        bg = a < 0.05
        fg = a > 0.95
        if bg.any():
            room.append(c[bg].mean(0))
        if fg.any():
            person.append(c[fg].mean(0))
            lum = c[fg] @ [0.2126, 0.7152, 0.0722]
            light.append(lum.mean())
    to_hex = lambda v: "#" + "".join(f"{int(round(x)):02X}" for x in v)
    rm = np.mean(room, 0) if room else np.array([128, 128, 128])
    pm = np.mean(person, 0) if person else np.array([128, 128, 128])
    log(f"scene: room {to_hex(rm)}, person {to_hex(pm)}")
    return {"version": 1, "room": to_hex(rm), "person": to_hex(pm),
            "roomRgb": [round(x, 1) for x in rm], "personRgb": [round(x, 1) for x in pm]}


# ---------------------------------------------------------------- plate

def push_pull_fill(img: np.ndarray, known: np.ndarray) -> np.ndarray:
    """Fill the unknown pixels with a smooth pyramid fill (push-pull)."""
    img = img.astype(np.float32)
    wgt = known.astype(np.float32)
    levels = []
    ci, cw = img * wgt[..., None], wgt
    while min(ci.shape[:2]) > 4:
        levels.append((ci, cw))
        ci = cv2.resize(ci, (ci.shape[1] // 2, ci.shape[0] // 2), interpolation=cv2.INTER_AREA)
        cw = cv2.resize(cw, (cw.shape[1] // 2, cw.shape[0] // 2), interpolation=cv2.INTER_AREA)
    cur = ci / np.maximum(cw, 1e-6)[..., None]
    for li, lw in reversed(levels):
        up = cv2.resize(cur, (li.shape[1], li.shape[0]), interpolation=cv2.INTER_LINEAR)
        val = li / np.maximum(lw, 1e-6)[..., None]
        k = np.clip(lw * 4, 0, 1)[..., None]
        cur = val * k + up * (1 - k)
    return cur


def plate_from_clip(clip: Path, info: dict) -> np.ndarray:
    """The median of up to 2 s of the empty room. The median removes noise and small moves."""
    p = probe(clip)
    W, H = info["width"], info["height"]
    # The empty-room clip must have the same framing. Scale it to the clip size.
    if abs(p["width"] / p["height"] - W / H) > 0.01:
        log(f"plate: WARNING the empty-room clip is {p['width']}x{p['height']}, the take is {W}x{H}")
    stack = []
    for i, f in enumerate(frames(clip, W, H, "rgb24")):
        if i >= int(p["fps"] * 2):
            break
        if i % 2 == 0:
            stack.append(f)
    return np.median(np.stack(stack), axis=0).astype(np.uint8)


def test_plate(prep: Path, info: dict) -> np.ndarray:
    """A rough plate from the take itself. For tests only: the room behind the
    person is never seen, so the fill there is a smooth guess."""
    W, H = info["width"], info["height"]
    s = 2
    w, h = W // s, H // s
    alphas = load_alpha(prep, info, s)[2]
    rgbs = frames(prep / "base.webm", w, h, "rgb24")
    acc = np.zeros((h, w, 3), np.float64)
    cnt = np.zeros((h, w), np.float64)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31))
    seen = 0
    for i, (a, c) in enumerate(zip(alphas, rgbs)):
        if i % 4:
            continue
        seen += 1
        # Grow the person by 15 px (half size), so the halo of the matte stays out.
        person = cv2.dilate((a > 10).astype(np.uint8), kernel)
        bg = person == 0
        acc[bg] += c[bg]
        cnt[bg] += 1
    # A pixel is "room" only when the matte calls it room in most frames. Holes
    # in the matte (objects in the hands) are room in a few frames only.
    known = cnt >= max(1, 0.6 * seen)
    mean = acc / np.maximum(cnt, 1)[..., None]
    filled = push_pull_fill(mean, known)
    # Soften the guessed area and add a little grain, so it reads as an out-of-focus room.
    blur = cv2.GaussianBlur(filled, (0, 0), 14)
    grown = cv2.dilate((~known).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (41, 41)))
    unknown = cv2.GaussianBlur(grown.astype(np.float32), (0, 0), 22)[..., None]
    out = filled * (1 - unknown) + blur * unknown
    rng = np.random.default_rng(7)
    out += rng.normal(0, 2.0, out.shape) * unknown
    out = np.clip(out, 0, 255).astype(np.uint8)
    log(f"test plate: {100 * (1 - known.mean()):.0f}% of the frame was never seen and is a guess")
    return cv2.resize(out, (W, H), interpolation=cv2.INTER_CUBIC)


# ---------------------------------------------------------------- snaps

def detect_snaps(audio: Path) -> dict:
    """Find finger snaps: a very fast rise of high-frequency energy that dies in
    a few tens of ms. Speech sounds ("s", "t", "k") are longer or weaker."""
    sr = 44100
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(audio), "-vn", "-ac", "1", "-ar", str(sr),
         "-f", "f32le", "-"], capture_output=True,
    ).stdout
    x = np.frombuffer(raw, np.float32).astype(np.float64)
    if len(x) < sr // 10:
        log("snaps: no audio")
        return {"version": 1, "snaps": [], "candidates": []}
    n, hop = 512, 128
    win = np.hanning(n)
    count = 1 + (len(x) - n) // hop
    idx = np.arange(n)[None, :] + hop * np.arange(count)[:, None]
    spec = np.abs(np.fft.rfft(x[idx] * win, axis=1)) ** 2
    freqs = np.fft.rfftfreq(n, 1 / sr)
    hf = spec[:, (freqs >= 2000) & (freqs <= 12000)].sum(1) + 1e-12
    lf = spec[:, (freqs >= 80) & (freqs < 1200)].sum(1) + 1e-12
    db = 10 * np.log10(hf)
    t = (np.arange(count) * hop + n / 2) / sr
    ms = lambda v: max(1, int(round(v / 1000 * sr / hop)))
    pre, post, tail = ms(40), ms(25), ms(70)
    floor = np.percentile(db, 95)
    cands = []
    i = pre
    while i < count - tail:
        if db[i] < floor + 3 or db[i] < db[i - 1] or db[i] < db[i + 1]:
            i += 1
            continue
        rise = db[i] - np.median(db[i - pre : i - ms(5)])
        drop = db[i] - np.max(db[i + post : i + tail])
        ratio = hf[i] / (hf[i] + lf[i])
        loud = db[i] - floor
        score = min(rise / 25, 1) * 0.4 + min(drop / 15, 1) * 0.3 + min(ratio / 0.7, 1) * 0.15 + min(loud / 12, 1) * 0.15
        ok = rise >= 18 and drop >= 10 and ratio >= 0.45 and loud >= 6
        cands.append({"t": round(float(t[i]), 3), "score": round(float(score), 3),
                      "rise": round(float(rise), 1), "drop": round(float(drop), 1),
                      "hf": round(float(ratio), 2), "snap": bool(ok)})
        i += ms(250)
    snaps = [c["t"] for c in cands if c["snap"]]
    log(f"snaps: {len(snaps)} found {snaps}")
    cands.sort(key=lambda c: -c["score"])
    return {"version": 1, "snaps": snaps, "candidates": cands[:10]}


# ---------------------------------------------------------------- main

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("prepared")
    ap.add_argument("--plate", help="a 2 s recording of the empty room, same camera position")
    ap.add_argument("--test-plate", action="store_true", help="make a rough plate from the take (tests only)")
    ap.add_argument("--audio", help="find the snaps in this file (default: base.webm), for example a separate mic recording")
    ap.add_argument("--only", default="face,outline,snaps,scene,plate")
    a = ap.parse_args()
    prep = Path(a.prepared)
    only = set(a.only.split(","))
    info = probe(prep / "base.webm") if only - {"snaps"} else {}

    def write(name: str, data: dict):
        (prep / name).write_text(json.dumps(data, separators=(",", ":")))

    if "face" in only:
        write("face.json", track_face(prep, info))
    if "outline" in only:
        write("outline.json", outline(prep, info))
    if "snaps" in only:
        write("events.json", detect_snaps(Path(a.audio) if a.audio else prep / "base.webm"))
    if "scene" in only:
        write("scene.json", scene(prep, info))
    if "plate" in only and (a.plate or a.test_plate):
        img = plate_from_clip(Path(a.plate), info) if a.plate else test_plate(prep, info)
        cv2.imwrite(str(prep / "plate.png"), cv2.cvtColor(img, cv2.COLOR_RGB2BGR))
        log(f"plate: wrote plate.png ({'from ' + a.plate if a.plate else 'TEST plate'})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
