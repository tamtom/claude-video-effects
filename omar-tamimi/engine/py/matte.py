# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = [
#   "mediapipe==0.10.21",
#   "numpy>=1.26,<2",
# ]
# ///
"""The person matte without WebGPU (the fallback for MODNet).

    uv run py/matte.py <cut.mp4> <prepared dir>

It writes base.webm (the original frames, VP9) and foreground.webm (the
person with alpha, VP9 + alpha) in <prepared dir>.

1. MediaPipe selfie_multiclass_256x256 gives the person confidence (hair,
   body skin, face skin, and clothes) on a square copy of the frame.
2. A guided filter (OpenCV ximgproc) aligns the soft mask with the edges of
   the frame. Hair and shoulders then get a clean edge.
3. A light blend with the last frame removes flicker.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np

from models import model_path

PERSON = (1, 2, 3, 4)


def log(*a):
    print("matte:", *a, file=sys.stderr, flush=True)


def probe(path: Path) -> dict:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height,r_frame_rate", "-of", "json", str(path)],
        check=True, capture_output=True,
    ).stdout
    s = json.loads(out)["streams"][0]
    return {"w": s["width"], "h": s["height"], "rate": s["r_frame_rate"]}


def main() -> int:
    if len(sys.argv) < 3 or "--help" in sys.argv:
        print(__doc__)
        return 0
    cut, out = Path(sys.argv[1]), Path(sys.argv[2])
    import mediapipe as mp
    from mediapipe.tasks.python import BaseOptions, vision

    info = probe(cut)
    W, H = info["w"], info["h"]
    num, den = (int(x) for x in info["rate"].split("/"))
    fps = num / (den or 1)

    # The base layer: a plain VP9 copy of the frames, in parallel.
    base = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-y", "-i", str(cut), "-an", "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "20",
         "-deadline", "realtime", "-cpu-used", "8", "-row-mt", "1", str(out / "base.webm")],
    )
    seg = vision.ImageSegmenter.create_from_options(
        vision.ImageSegmenterOptions(
            base_options=BaseOptions(model_asset_path=model_path("selfie_multiclass_256x256.tflite")),
            running_mode=vision.RunningMode.VIDEO,
            output_confidence_masks=True,
            output_category_mask=False,
        )
    )
    reader = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-i", str(cut), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        stdout=subprocess.PIPE,
    )
    enc = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{W}x{H}",
         "-r", info["rate"], "-i", "-", "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-auto-alt-ref", "0",
         "-b:v", "0", "-crf", "18", "-row-mt", "1", "-deadline", "good", "-cpu-used", "5",
         "-metadata:s:v:0", "alpha_mode=1", str(out / "foreground.webm")],
        stdin=subprocess.PIPE,
    )
    side = max(W, H)
    left, top = (side - W) // 2, (side - H) // 2
    gw, gh = W // 2, H // 2
    prev = None
    n = 0
    size = W * H * 3
    while True:
        buf = reader.stdout.read(size)
        if len(buf) < size:
            break
        rgb = np.frombuffer(buf, np.uint8).reshape(H, W, 3)
        sq = np.zeros((side, side, 3), np.uint8)
        sq[top:top + H, left:left + W] = rgb
        small = cv2.resize(sq, (512, 512), interpolation=cv2.INTER_AREA)
        res = seg.segment_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(small)),
                                    int(round(n * 1000 / fps)))
        conf = np.clip(sum(res.confidence_masks[c].numpy_view() for c in PERSON), 0, 1).astype(np.float32)
        conf = cv2.resize(conf, (side, side), interpolation=cv2.INTER_LINEAR)[top:top + H, left:left + W]
        # The guided filter on a half-size image: the mask follows the real edges.
        guide = cv2.resize(rgb, (gw, gh), interpolation=cv2.INTER_AREA).astype(np.float32) / 255
        m = cv2.resize(conf, (gw, gh), interpolation=cv2.INTER_AREA)
        m = cv2.ximgproc.guidedFilter(guide, m, max(4, gw // 90), 1e-3)
        m = np.clip((m - 0.35) / 0.3, 0, 1)
        # Keep the largest part only (the person), so small false areas go away.
        hard = (m > 0.5).astype(np.uint8)
        cnt, lab, stats, _ = cv2.connectedComponentsWithStats(hard, 8)
        if cnt > 2:
            biggest = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
            keep = cv2.dilate((lab == biggest).astype(np.uint8), np.ones((15, 15), np.uint8))
            m = m * keep
        if prev is not None:
            m = 0.7 * m + 0.3 * prev
        prev = m
        alpha = cv2.resize(m, (W, H), interpolation=cv2.INTER_LINEAR)
        frame = np.dstack([rgb, (alpha * 255).round().astype(np.uint8)])
        enc.stdin.write(frame.tobytes())
        n += 1
    seg.close()
    reader.wait()
    enc.stdin.close()
    if enc.wait() != 0 or base.wait() != 0:
        log("ffmpeg failed")
        return 1
    log(f"{n} frames")
    return 0


if __name__ == "__main__":
    sys.exit(main())
