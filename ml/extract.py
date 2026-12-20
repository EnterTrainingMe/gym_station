"""MoveNet keypoints from a video, same crop logic and frame format as the phone app.

Port of enter_training_me/lib/services/video/pose/movenet_crop.dart and
movenet_pose_landmark_detector.dart: keep the three in step.

    python extract.py video.mp4 > track.json
    python extract.py video.mp4 --model lightning --bench
"""
import argparse
import json
import os
import pathlib
import sys
import time

import numpy as np

# MOVENET_DIR: where the station image keeps the model (ml/models); on the Mac the app's own copy is used.
MODELS = pathlib.Path(os.environ.get("MOVENET_DIR") or pathlib.Path(__file__).resolve().parents[2] / "enter_training_me/assets/models")
INTERVAL_MS = 100
MAX_WIDTH = 480  # the app decodes stills at this width

# MoveNet keypoint -> slot in the app's 33-landmark layout
LANDMARK_OF = {0: 0, 3: 7, 4: 8, 5: 11, 6: 12, 7: 13, 8: 14, 9: 15, 10: 16,
               11: 23, 12: 24, 13: 25, 14: 26, 15: 27, 16: 28}
SHOULDERS_HIPS = (5, 6, 11, 12)


def full_region(w, h):
    """(y_min, x_min, height, width) in image units: the whole image padded square."""
    if w > h:
        return ((h / 2 - w / 2) / h, 0.0, w / h, 1.0)
    return (0.0, (w / 2 - h / 2) / w, 1.0, h / w)


def region_around(kp, w, h):
    """Crop for the next sample, kp = 17 x (y, x, score) in image units."""
    score = kp[:, 2]
    if not ((score[11] > 0.2 or score[12] > 0.2) and (score[5] > 0.2 or score[6] > 0.2)):
        return full_region(w, h)
    py, px = kp[:, 0] * h, kp[:, 1] * w
    cy, cx = (py[11] + py[12]) / 2, (px[11] + px[12]) / 2
    seen = score >= 0.2
    half = max(
        max(abs(cx - px[k]) for k in SHOULDERS_HIPS) * 1.9,
        max(abs(cy - py[k]) for k in SHOULDERS_HIPS) * 1.9,
        float(np.abs(cy - py[seen]).max(initial=0)) * 1.2,
        float(np.abs(cx - px[seen]).max(initial=0)) * 1.2,
    )
    half = min(half, max(cx, w - cx, cy, h - cy))
    if half > max(w, h) / 2:
        return full_region(w, h)
    return ((cy - half) / h, (cx - half) / w, 2 * half / h, 2 * half / w)


def sample(rgb, region, size):
    """Nearest-pixel square of the region, black outside the image."""
    h, w = rgb.shape[:2]
    y_min, x_min, rh, rw = region
    sy = np.floor(y_min * h + (np.arange(size) + 0.5) * (rh * h / size)).astype(int)
    sx = np.floor(x_min * w + (np.arange(size) + 0.5) * (rw * w / size)).astype(int)
    out = np.zeros((size, size, 3), np.uint8)
    yi, xi = (sy >= 0) & (sy < h), (sx >= 0) & (sx < w)
    out[np.ix_(yi, xi)] = rgb[np.ix_(sy[yi], sx[xi])]
    return out


def to_landmarks(kp):
    """MoveNet image-space keypoints -> the app's flat [x, y, likelihood] * 33."""
    out = [0.0] * 99
    for k, slot in LANDMARK_OF.items():
        y, x, score = (float(v) for v in kp[k])
        out[slot * 3:slot * 3 + 3] = [
            round(min(max(x, 0.0), 1.0), 3),
            round(min(max(y, 0.0), 1.0), 3),
            round(min(max(score * 5 / 3, 0.0), 1.0), 3),
        ]
    return out


class Detector:
    """Stateful (tracks the person): one per video or stream."""

    def __init__(self, model="thunder", threads=4):
        from ai_edge_litert.interpreter import Interpreter

        path = MODELS / f"movenet_singlepose_{model}_f16.tflite"
        if not path.exists():
            path = pathlib.Path(model)
        self.net = Interpreter(model_path=str(path), num_threads=threads)
        self.net.allocate_tensors()
        self.input = self.net.get_input_details()[0]
        self.output = self.net.get_output_details()[0]["index"]
        self.size = int(self.input["shape"][1])
        self.region = None

    def _infer(self, rgb, region):
        x = sample(rgb, region, self.size)[None].astype(self.input["dtype"])
        self.net.set_tensor(self.input["index"], x)
        self.net.invoke()
        kp = self.net.get_tensor(self.output).reshape(17, 3).astype(float)
        y_min, x_min, h, w = region
        kp[:, 0] = y_min + kp[:, 0] * h
        kp[:, 1] = x_min + kp[:, 1] * w
        return kp

    @staticmethod
    def _is_person(kp):
        return (kp[:, 2] >= 0.3).sum() >= 6

    def detect(self, rgb):
        h, w = rgb.shape[:2]
        if self.region is None:
            kp = self._infer(rgb, full_region(w, h))
            if not self._is_person(kp):
                return None
            kp = self._infer(rgb, region_around(kp, w, h))
        else:
            kp = self._infer(rgb, self.region)
        if not self._is_person(kp):
            self.region = None
            return None
        self.region = region_around(kp, w, h)
        return to_landmarks(kp)


def extract(source, detector, interval_ms=INTERVAL_MS, threads=None):
    """{durationMs, aspect, frames: [{t, p}], msPerFrame} for a video file or URL."""
    import cv2  # only here: the station worker (station_pose.py) needs no OpenCV
    if threads:  # decoding a 4K phone video takes every core otherwise
        cv2.setNumThreads(threads)
        cap = cv2.VideoCapture(str(source), cv2.CAP_FFMPEG, [cv2.CAP_PROP_N_THREADS, threads])
    else:
        cap = cv2.VideoCapture(str(source))
    if not cap.isOpened():
        raise RuntimeError(f"cannot open {source}")
    frames, aspect, due, t, spent, tried = [], None, 0.0, 0.0, 0.0, 0
    while cap.grab():
        t = cap.get(cv2.CAP_PROP_POS_MSEC)
        if t + 1 < due:
            continue
        ok, bgr = cap.retrieve()
        if not ok:
            continue
        h, w = bgr.shape[:2]
        widest = getattr(detector, "max_width", MAX_WIDTH)
        if w > widest:
            h, w = round(h * widest / w), widest
            bgr = cv2.resize(bgr, (w, h), interpolation=cv2.INTER_AREA)
        aspect = w / h
        start = time.perf_counter()
        points = detector.detect(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
        spent += time.perf_counter() - start
        tried += 1
        if points is not None:
            frames.append({"t": int(due), "p": points})
        while due <= t + 1:
            due += interval_ms
    cap.release()
    if aspect is None:
        raise RuntimeError(f"no frame decoded from {source}")
    return {"durationMs": int(t), "aspect": aspect, "frames": frames,
            "msPerFrame": round(1000 * spent / tried, 1)}


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("source")
    args.add_argument("--model", default="thunder", help="thunder, lightning, rtmpose (slower, stronger) or a .tflite path")
    args.add_argument("--threads", type=int, help="cores to use (default: 4 for the model, all for decoding)")
    args.add_argument("--interval", type=int, default=INTERVAL_MS, help="ms between two samples")
    args.add_argument("--bench", action="store_true", help="print the speed, not the track")
    a = args.parse_args()
    if a.model == "rtmpose":
        import rtm

        detector = rtm.Detector()
    else:
        detector = Detector(a.model, a.threads or 4)
    result = extract(a.source, detector, a.interval, a.threads)
    if a.bench:
        fps = 1000 / result["msPerFrame"]
        print(f"{a.model}: {result['msPerFrame']} ms/frame = {fps:.1f} fps, "
              f"{len(result['frames'])} frames with a person", file=sys.stderr)
    else:
        json.dump(result, sys.stdout, separators=(",", ":"))
