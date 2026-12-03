# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "mediapipe==0.10.21",
#   "numpy>=1.26,<2",
#   "opencv-python-headless>=4.9,<5",
# ]
# ///
"""Make a person-only foreground for one prepared clip.

    uv run py/person-matte.py <prepared dir> [--out foreground-person.webm]
                              [--dilate 4] [--feather 3] [--zoom 0.6] [--grabcut 0.3]
                              [--frame <n>] [--debug <frame>]

The main matte (foreground.webm) includes objects that touch the person, for
example an office chair. This script keeps only the person:

1. MediaPipe selfie_multiclass_256x256 gives a confidence for each class. The
   person is hair + body-skin + face-skin + clothes. Background and "others"
   (the chair, accessories) are not the person.
2. The model runs on a square crop around the MODNet matte, at 256x256. A
   zoom pass on 3x3 tiles of half the crop removes small gaps that the full
   crop calls "person" (--zoom, the "not person" level).
3. Below the chin (face.json), GrabCut removes the colours of the room from the
   mask, for example a chair between an arm and the body (--grabcut).
4. The person mask gets a small dilate (px at 1080 wide) and a feather. Then it
   multiplies the MODNet alpha. The soft hair edge of MODNet stays.

It reads base.webm (the full picture, for the model) and foreground.webm (the
colour and the alpha). It writes <out> (VP9 with alpha) in the same folder.
--debug <frame> writes debug-<frame>.png (the new alpha next to the old alpha)
and stops after that frame.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np

from models import model_path
# 0 background, 1 hair, 2 body-skin, 3 face-skin, 4 clothes, 5 others.
PERSON = (1, 2, 3, 4)


def log(*a):
    print("person-matte:", *a, file=sys.stderr, flush=True)


def probe(path: Path) -> dict:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height,r_frame_rate", "-of", "json", str(path)],
        check=True, capture_output=True,
    ).stdout
    s = json.loads(out)["streams"][0]
    n, d = (int(x) for x in s["r_frame_rate"].split("/"))
    return {"w": s["width"], "h": s["height"], "fps": n / (d or 1), "rate": s["r_frame_rate"]}


def reader(path: Path, w: int, h: int, pix: str, alpha: bool):
    ch = {"rgb24": 3, "rgba": 4}[pix]
    args = ["ffmpeg", "-v", "error"]
    if alpha:
        args += ["-c:v", "libvpx-vp9"]  # the native VP9 decoder drops the alpha
    args += ["-i", str(path), "-an", "-vf", f"scale={w}:{h}", "-f", "rawvideo", "-pix_fmt", pix, "-"]
    p = subprocess.Popen(args, stdout=subprocess.PIPE)
    size = w * h * ch
    try:
        while True:
            buf = p.stdout.read(size)
            if len(buf) < size:
                break
            yield np.frombuffer(buf, np.uint8).reshape(h, w, ch)
    finally:
        p.stdout.close()
        p.wait()


def square_crop(alpha: np.ndarray, margin: float = 0.08):
    """A square box around the matte, inside the frame where possible."""
    h, w = alpha.shape
    ys, xs = np.nonzero(alpha > 32)
    if len(xs) == 0:
        return 0, 0, max(w, h)
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    side = int(max(x1 - x0, y1 - y0) * (1 + 2 * margin))
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    left, top = int(round(cx - side / 2)), int(round(cy - side / 2))
    return left, top, side


def crop_padded(img: np.ndarray, left: int, top: int, side: int) -> np.ndarray:
    h, w = img.shape[:2]
    out = np.zeros((side, side) + img.shape[2:], img.dtype)
    sx0, sy0 = max(0, left), max(0, top)
    sx1, sy1 = min(w, left + side), min(h, top + side)
    if sx1 > sx0 and sy1 > sy0:
        out[sy0 - top:sy1 - top, sx0 - left:sx1 - left] = img[sy0:sy1, sx0:sx1]
    return out


def grabcut_below(rgb: np.ndarray, alpha: np.ndarray, hard: np.ndarray, k: float) -> np.ndarray:
    """Remove the parts of the person mask that have the colours of the room.

    The rows below the chin only (no hair and no beard here). The room outside
    the MODNet matte, and the parts the model calls "not person", teach the
    background colours (the chair is there too). The rest is "probably person".
    So a chair gap between an arm and the body goes to the background.
    """
    h, w = hard.shape
    sw, sh = max(1, w // 2), max(1, h // 2)
    small = cv2.resize(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), (sw, sh), interpolation=cv2.INTER_AREA)
    a_s = cv2.resize(alpha, (sw, sh), interpolation=cv2.INTER_AREA)
    h_s = cv2.resize(hard, (sw, sh), interpolation=cv2.INTER_NEAREST)
    gc = np.full((sh, sw), cv2.GC_PR_FGD, np.uint8)
    gc[(a_s < 128) | (h_s == 0)] = cv2.GC_BGD
    # The core of the body (far from every edge) is surely the person.
    core = cv2.erode(h_s, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (int(61 * k) | 1,) * 2))
    gc[core > 0] = cv2.GC_FGD
    if not (gc == cv2.GC_BGD).any() or not (gc != cv2.GC_BGD).any():
        return hard
    bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
    cv2.grabCut(small, gc, None, bgd, fgd, 4, cv2.GC_INIT_WITH_MASK)
    keep = ((gc == cv2.GC_FGD) | (gc == cv2.GC_PR_FGD)).astype(np.uint8)
    # Smooth the cut: close small notches (shirt folds), then open thin strips.
    r = max(1, int(round(3 * k)))
    ker = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
    keep = cv2.morphologyEx(cv2.morphologyEx(keep, cv2.MORPH_CLOSE, ker), cv2.MORPH_OPEN, ker)
    keep = cv2.resize(keep, (w, h), interpolation=cv2.INTER_NEAREST)
    return hard & keep


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("prep")
    ap.add_argument("--out", default="foreground-person.webm")
    ap.add_argument("--dilate", type=float, default=4, help="px at 1080 wide")
    ap.add_argument("--feather", type=float, default=3, help="px at 1080 wide")
    ap.add_argument("--zoom", type=float, default=0.6,
                    help="remove where the 2x tiles say 'not person' above this (0 = off)")
    ap.add_argument("--grabcut", type=float, default=0.3,
                    help="GrabCut below the chin + this part of the face height (0 = off)")
    ap.add_argument("--debug", type=int, default=None)
    ap.add_argument("--frame", type=int, default=None,
                    help="process only this frame; the other frames keep the main alpha (fast, for a freeze)")
    a = ap.parse_args()

    import mediapipe as mp
    from mediapipe.tasks.python import BaseOptions, vision

    model = model_path("selfie_multiclass_256x256.tflite")

    prep = Path(a.prep)
    fg_path, base_path = prep / "foreground.webm", prep / "base.webm"
    info = probe(fg_path)
    W, H = info["w"], info["h"]
    k = W / 1080
    dil = max(1, int(round(a.dilate * k)))
    feather = max(0.5, a.feather * k)
    dil_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * dil + 1, 2 * dil + 1))

    seg = vision.ImageSegmenter.create_from_options(
        vision.ImageSegmenterOptions(
            base_options=BaseOptions(model_asset_path=model),
            running_mode=vision.RunningMode.VIDEO,
            output_confidence_masks=True,
            output_category_mask=False,
        )
    )

    zoom_seg = vision.ImageSegmenter.create_from_options(
        vision.ImageSegmenterOptions(
            base_options=BaseOptions(model_asset_path=model),
            running_mode=vision.RunningMode.IMAGE,
            output_confidence_masks=True,
            output_category_mask=False,
        )
    )

    face = None
    if (prep / "face.json").exists():
        face = json.loads((prep / "face.json").read_text())
        if not face.get("frames"):
            face = None

    out_path = prep / a.out
    tmp_path = prep / (a.out + ".part.webm")
    enc = None
    if a.debug is None:
        enc = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba",
             "-s", f"{W}x{H}", "-r", info["rate"], "-i", "-",
             "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-auto-alt-ref", "0",
             "-b:v", "0", "-crf", "18", "-row-mt", "1", "-deadline", "good", "-cpu-used", "4",
             "-metadata:s:v:0", "alpha_mode=1", str(tmp_path)],
            stdin=subprocess.PIPE,
        )

    n = 0
    for fg, base in zip(reader(fg_path, W, H, "rgba", True), reader(base_path, W, H, "rgb24", False)):
        alpha = fg[..., 3]
        if a.frame is not None and n != a.frame and a.debug is None:
            enc.stdin.write(fg.tobytes())
            n += 1
            continue
        left, top, side = square_crop(alpha)
        sq = crop_padded(base, left, top, side)
        crop = cv2.resize(sq, (512, 512), interpolation=cv2.INTER_AREA)
        img = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(crop))
        res = seg.segment_for_video(img, int(round(n * 1000 / info["fps"])))
        conf = np.clip(sum(res.confidence_masks[c].numpy_view() for c in PERSON), 0, 1)
        person_sq = cv2.resize(conf.astype(np.float32), (side, side), interpolation=cv2.INTER_LINEAR)
        if a.zoom:
            # The zoom pass: 3x3 tiles of half the crop (50% overlap), so the model
            # sees small gaps (a chair between an arm and the body) at 2x. It only
            # removes: the mean "not person" of the tiles must be high.
            not_sum = np.zeros((side, side), np.float32)
            hits = np.zeros((side, side), np.float32)
            t = side // 2
            for ty in (0, side // 4, side - t):
                for tx in (0, side // 4, side - t):
                    tile = cv2.resize(sq[ty:ty + t, tx:tx + t], (512, 512), interpolation=cv2.INTER_AREA)
                    if not tile.any():
                        continue
                    r = zoom_seg.segment(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(tile)))
                    bg = np.clip(r.confidence_masks[0].numpy_view() + r.confidence_masks[5].numpy_view(), 0, 1)
                    not_sum[ty:ty + t, tx:tx + t] += cv2.resize(bg.astype(np.float32), (t, t), interpolation=cv2.INTER_LINEAR)
                    hits[ty:ty + t, tx:tx + t] += 1
            zoom_not = np.where(hits > 0, not_sum / np.maximum(hits, 1), 0)
            person_sq = np.where(zoom_not > a.zoom, 0, person_sq)
        # Back to the frame: the crop box at full size, then the visible part.
        person = np.zeros((H, W), np.float32)
        sx0, sy0 = max(0, left), max(0, top)
        sx1, sy1 = min(W, left + side), min(H, top + side)
        person[sy0:sy1, sx0:sx1] = person_sq[sy0 - top:sy1 - top, sx0 - left:sx1 - left]
        # A clean, soft person mask: threshold, keep the large parts, dilate, feather.
        hard = (person > 0.5).astype(np.uint8)
        if a.grabcut and face:
            fr = face["frames"][min(n, len(face["frames"]) - 1)]
            fk = W / face["width"]
            y0 = int((fr["points"]["chin"][1] + a.grabcut * fr["h"]) * fk)
            if 0 < y0 < H - 32:
                hard[y0:] = grabcut_below(base[y0:], alpha[y0:], hard[y0:], k)
        cnt, lab, stats, _ = cv2.connectedComponentsWithStats(hard, 8)
        if cnt > 1:
            biggest = stats[1:, cv2.CC_STAT_AREA].max()
            keep = [i for i in range(1, cnt) if stats[i, cv2.CC_STAT_AREA] >= 0.05 * biggest]
            hard = np.isin(lab, keep).astype(np.uint8)
        # Fill small holes inside the body (model noise).
        inv = 1 - hard
        cnt, lab, stats, _ = cv2.connectedComponentsWithStats(inv, 4)
        for i in range(1, cnt):
            x, y, w, h, area = stats[i]
            touches = x == 0 or y == 0 or x + w == W or y + h == H
            if not touches and area < 0.002 * W * H:
                hard[lab == i] = 1
        mask = cv2.dilate(hard, dil_kernel).astype(np.float32)
        mask = cv2.GaussianBlur(mask, (0, 0), feather)
        new_alpha = (alpha.astype(np.float32) * mask).round().clip(0, 255).astype(np.uint8)

        if a.debug is not None:
            if n == a.debug:
                vis = np.concatenate([
                    cv2.cvtColor(alpha, cv2.COLOR_GRAY2BGR),
                    cv2.cvtColor(new_alpha, cv2.COLOR_GRAY2BGR),
                    cv2.cvtColor(base, cv2.COLOR_RGB2BGR) * (new_alpha[..., None] / 255.0),
                ], axis=1).astype(np.uint8)
                p = prep / f"debug-{n}.png"
                cv2.imwrite(str(p), vis)
                log("wrote", p)
                return 0
        else:
            frame = fg.copy()
            frame[..., 3] = new_alpha
            enc.stdin.write(frame.tobytes())
        n += 1
        if n % 30 == 0:
            log(f"{n} frames")

    seg.close()
    zoom_seg.close()
    enc.stdin.close()
    if enc.wait() != 0:
        log("ffmpeg failed")
        return 1
    tmp_path.replace(out_path)
    log(f"done: {n} frames → {out_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
