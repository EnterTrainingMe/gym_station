"""Keypoints of a live camera for the whole session, written for later learning (rep counting, rest vs exercise).

The station decodes the camera once (it also needs the picture for motion) and pipes raw frames here:
per frame 8 bytes (float64 little-endian, epoch ms) + width*height*3 bytes of RGB. The station decides how often to send
(a few per second while nothing moves, 10 while someone lifts), so this worker just runs the detector on what it gets.

Output, rotated every --rotate-s: <out>/kp_<epochMs>.jsonl.gz, first line {"header": {...}}, then {"t": epochMs, "p": [x,y,likelihood]*33 | null}
(same landmark layout as the phone: extract.to_landmarks; null = nobody seen). Flushed every few seconds: a crash loses seconds, not a file.

    python station_pose.py --width 480 --height 270 --out data/sessions/<id>/<camera> [--camera name] [--model lightning]
"""
import argparse
import gzip
import json
import pathlib
import signal
import sys
import time

import numpy as np

import extract

FLUSH_S = 5


def read_exact(stream, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = stream.read(n - len(buf))
        if not chunk:
            return None
        buf += chunk
    return bytes(buf)


class Writer:
    def __init__(self, out, header, rotate_s):
        self.out, self.header, self.rotate_ms = pathlib.Path(out), header, rotate_s * 1000
        self.out.mkdir(parents=True, exist_ok=True)
        self.slot = self.file = None
        self.flushed = time.monotonic()

    def write(self, t_ms, points):
        slot = int(t_ms // self.rotate_ms)
        if slot != self.slot:
            self.close()
            self.slot = slot
            self.file = gzip.open(self.out / f"kp_{int(t_ms)}.jsonl.gz", "wt", compresslevel=6)
            self.file.write(json.dumps({"header": {**self.header, "startMs": int(t_ms)}}, separators=(",", ":")) + "\n")
        self.file.write(json.dumps({"t": int(t_ms), "p": points}, separators=(",", ":")) + "\n")
        if time.monotonic() - self.flushed > FLUSH_S:
            self.file.flush()  # Z_SYNC_FLUSH: what is written so far stays readable if the Pi loses power
            self.flushed = time.monotonic()

    def close(self):
        if self.file:
            self.file.close()
            self.file = None


class StdoutWriter:
    """--out -: one clip measured by the station (station/src/analysis): JSON lines on stdout, times = ms in the video."""

    def write(self, t_ms, points):
        sys.stdout.write(json.dumps({"t": round(t_ms), "p": points}, separators=(",", ":")) + "\n")

    def close(self):
        sys.stdout.flush()


class LiveTee:
    """--live: every frame is also a JSON line on stdout, for the station's live rep counter (the file writer stays the record)."""

    def __init__(self, inner):
        self.inner = inner

    def write(self, t_ms, points):
        self.inner.write(t_ms, points)
        sys.stdout.write(json.dumps({"t": int(t_ms), "p": points}, separators=(",", ":")) + "\n")
        sys.stdout.flush()

    def close(self):
        self.inner.close()


def run(stream, detector, writer, width, height):
    frame_bytes = width * height * 3
    n = 0
    while True:
        head = read_exact(stream, 8)
        body = head and read_exact(stream, frame_bytes)
        if not body:
            return n
        t_ms = np.frombuffer(head, "<f8")[0]
        rgb = np.frombuffer(body, np.uint8).reshape(height, width, 3)
        writer.write(t_ms, detector.detect(rgb))
        n += 1


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--width", type=int, required=True)
    ap.add_argument("--height", type=int, required=True)
    ap.add_argument("--out", required=True, help="a folder, or - for stdout")
    ap.add_argument("--camera", default="")
    ap.add_argument("--model", default="lightning")
    ap.add_argument("--threads", type=int, default=2)
    ap.add_argument("--rotate-s", type=int, default=300)
    ap.add_argument("--live", action="store_true", help="also print every frame as a JSON line on stdout")
    a = ap.parse_args()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # finally: below closes the file
    writer = StdoutWriter() if a.out == "-" else Writer(a.out, {"v": 1, "camera": a.camera, "model": a.model, "aspect": a.width / a.height}, a.rotate_s)
    if a.live and a.out != "-":
        writer = LiveTee(writer)
    try:
        run(sys.stdin.buffer, extract.Detector(a.model, a.threads), writer, a.width, a.height)
    finally:
        writer.close()
