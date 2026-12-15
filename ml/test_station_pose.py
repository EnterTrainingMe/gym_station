"""python -m unittest (in ml/): the frame pipe and the rotated, readable-after-crash files."""
import gzip
import io
import json
import struct
import tempfile
import unittest

import numpy as np

import station_pose

W, H = 8, 4


class FakeDetector:
    def detect(self, rgb):
        return None if rgb.max() == 0 else [0.5] * 99


def frames(*items):
    return io.BytesIO(b"".join(struct.pack("<d", t) + np.full((H, W, 3), v, np.uint8).tobytes() for t, v in items))


def lines(path):
    return [json.loads(l) for l in gzip.open(path, "rt")]


class PipeTest(unittest.TestCase):
    def test_frames_become_lines_and_files_rotate(self):
        with tempfile.TemporaryDirectory() as d:
            w = station_pose.Writer(d, {"v": 1}, rotate_s=10)
            n = station_pose.run(frames((1000.0, 9), (1500.0, 0), (12000.0, 9)), FakeDetector(), w, W, H)
            w.close()
            self.assertEqual(n, 3)
            files = sorted(__import__("pathlib").Path(d).glob("kp_*.jsonl.gz"))
            self.assertEqual([f.name for f in files], ["kp_1000.jsonl.gz", "kp_12000.jsonl.gz"])
            first = lines(files[0])
            self.assertEqual(first[0]["header"]["startMs"], 1000)
            self.assertEqual([l["t"] for l in first[1:]], [1000, 1500])
            self.assertIsNone(first[2]["p"])  # nobody seen is kept: it is what "rest" looks like
            self.assertEqual(len(first[1]["p"]), 99)

    def test_a_truncated_last_frame_is_dropped_not_fatal(self):
        with tempfile.TemporaryDirectory() as d:
            w = station_pose.Writer(d, {}, 60)
            s = frames((1.0, 9))
            s.write(b"\x00" * 5)  # camera died mid-frame
            s.seek(0)
            self.assertEqual(station_pose.run(s, FakeDetector(), w, W, H), 1)
            w.close()


if __name__ == "__main__":
    unittest.main()
