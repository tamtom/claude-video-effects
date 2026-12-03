"""Download the MediaPipe models once, from the official Google storage.

    uv run py/models.py

The models go to ~/.cache/mediapipe-models. The other scripts use the same folder.
"""
from __future__ import annotations

import sys
import urllib.request
from pathlib import Path

BASE = "https://storage.googleapis.com/mediapipe-models"
MODELS = {
    "face_landmarker.task": f"{BASE}/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
    "blaze_face_short_range.tflite": f"{BASE}/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite",
    "selfie_multiclass_256x256.tflite": f"{BASE}/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite",
}
MODEL_DIR = Path.home() / ".cache" / "mediapipe-models"


def model_path(name: str) -> str:
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    p = MODEL_DIR / name
    if not p.exists() or p.stat().st_size == 0:
        print(f"models: download {name}", file=sys.stderr, flush=True)
        tmp = p.with_suffix(p.suffix + ".part")
        urllib.request.urlretrieve(MODELS[name], tmp)
        tmp.replace(p)
    return str(p)


if __name__ == "__main__":
    for n in MODELS:
        print(model_path(n))
