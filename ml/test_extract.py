"""python -m unittest (in ml/): the crop port and the frame layout."""
import unittest

import numpy as np

from extract import full_region, region_around, sample, to_landmarks


class CropTest(unittest.TestCase):
    def test_full_region_pads_to_a_square(self):
        y, x, h, w = full_region(200, 100)
        self.assertEqual((y, x, h, w), (-0.5, 0.0, 2.0, 1.0))

    def test_no_torso_means_full_image(self):
        self.assertEqual(region_around(np.zeros((17, 3)), 200, 100), full_region(200, 100))

    def test_crop_is_square_in_pixels_around_the_hips(self):
        kp = np.zeros((17, 3))
        for k, (py, px) in {5: (0.3, 0.45), 6: (0.3, 0.55), 11: (0.5, 0.45), 12: (0.5, 0.55)}.items():
            kp[k] = (py, px, 1)
        y, x, h, w = region_around(kp, 400, 400)
        self.assertAlmostEqual(h * 400, w * 400)
        self.assertAlmostEqual(y + h / 2, 0.5)
        self.assertAlmostEqual(x + w / 2, 0.5)

    def test_outside_the_image_is_black(self):
        out = sample(np.full((10, 20, 3), 255, np.uint8), full_region(20, 10), 20)
        self.assertEqual(out[0].max(), 0)
        self.assertEqual(out[10].min(), 255)

    def test_landmark_layout(self):
        kp = np.zeros((17, 3))
        kp[11] = (0.25, 0.75, 0.3)  # left hip -> slot 23
        self.assertEqual(to_landmarks(kp)[69:72], [0.75, 0.25, 0.5])



class DatasetTest(unittest.TestCase):
    def test_lift_of_exercise_name(self):
        from export import lift_of

        self.assertEqual(lift_of("COMP BENCH PRESS"), "bench")
        self.assertEqual(lift_of("Soulevé de terre"), "deadlift")
        self.assertEqual(lift_of("FRONT SQUAT"), "squat")
        self.assertIsNone(lift_of("ROMANIAN DEADLIFT"))
        self.assertIsNone(lift_of("BULGARIAN SPLIT SQUAT"))
        self.assertIsNone(lift_of("PULL UP"))

    def test_score(self):
        from eval import score

        self.assertEqual(score([(5, 5), (5, 4), (5, 2), (8, 8)]), (0.5, 0.75))

    def test_rtm_follows_the_same_person_else_the_biggest(self):
        from rtm import follow

        lifter, passer_by = (0, 0, 100, 100), (200, 0, 260, 60)
        self.assertEqual(follow([passer_by, lifter], None), lifter)
        self.assertEqual(follow([lifter, passer_by], (195, 0, 255, 60)), passer_by)
        self.assertEqual(follow([], lifter), lifter)


if __name__ == "__main__":
    unittest.main()
