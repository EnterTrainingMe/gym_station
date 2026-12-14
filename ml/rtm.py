"""Opt-in stronger detector (`--model rtmpose`): finds every person (YOLOX), follows the lifter, RTMPose on them.

Slower than MoveNet; same frame format. Needs requirements-rtm.txt; weights are downloaded on first use.
"""
import numpy as np

from extract import to_landmarks

DETECT_EVERY = 5  # samples: a lifter's box barely moves in half a second


def area(b):
    return max(b[2] - b[0], 0) * max(b[3] - b[1], 0)


def overlap(a, b):
    inter = area((max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])))
    return inter / (area(a) + area(b) - inter + 1e-9)


def follow(boxes, previous):
    """The box that continues `previous`, else the biggest one (the filmed lifter is closest)."""
    if not len(boxes):
        return previous
    if previous is not None:
        same = max(boxes, key=lambda b: overlap(b, previous))
        if overlap(same, previous) > 0.3:
            return same
    return max(boxes, key=area)


class Detector:
    max_width = 720

    def __init__(self):
        from rtmlib import Body

        body = Body(mode="balanced", backend="onnxruntime", device="cpu")
        self.people, self.pose = body.det_model, body.pose_model
        self.box, self.n = None, 0

    def detect(self, rgb):
        bgr = rgb[:, :, ::-1]
        if self.box is None or self.n % DETECT_EVERY == 0:
            self.box = follow(self.people(bgr), self.box)
        self.n += 1
        if self.box is None:
            return None
        points, scores = self.pose(bgr, bboxes=[self.box])
        score = np.clip(scores[0], 0, 1)
        if (score >= 0.5).sum() < 6:
            self.box = None
            return None
        h, w = rgb.shape[:2]
        # to_landmarks expects (y, x, MoveNet score) and scales the score by 5/3.
        return to_landmarks(np.column_stack((points[0][:, 1] / h, points[0][:, 0] / w, score * 0.6)))
