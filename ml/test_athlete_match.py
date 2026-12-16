import unittest
from athlete_match import identify

A, B = [1.0, 0.0], [0.0, 1.0]
ENROLLED = {'ann': [A], 'bob': [B]}


class IdentifyTest(unittest.TestCase):
    def test_face_confirms_queue(self):
        self.assertEqual(identify(ENROLLED, [[0.9, 0.1]], expected='ann')[:2], ('confirmed', 'ann'))

    def test_face_disagrees_with_queue_goes_to_a_person(self):
        self.assertEqual(identify(ENROLLED, [[0.1, 0.9]], expected='ann')[:2], ('conflict', 'bob'))

    def test_no_face_falls_back_to_queue(self):
        self.assertEqual(identify(ENROLLED, [], expected='ann'), ('queue_only', 'ann', 0.0))

    def test_ambiguous_face_is_not_guessed(self):
        self.assertEqual(identify(ENROLLED, [[0.7, 0.7]])[:2], ('unknown', None))

    def test_face_alone_without_queue(self):
        self.assertEqual(identify(ENROLLED, [[0.0, 1.0]])[:2], ('face_only', 'bob'))


if __name__ == '__main__':
    unittest.main()
