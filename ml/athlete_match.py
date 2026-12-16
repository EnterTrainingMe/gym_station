"""Who is in this clip? Pure matching logic (no model, no numpy), so it is testable anywhere.

Inputs are face embeddings (any embedder, e.g. OpenCV SFace) of the athletes' enrolment photos and of frames of the clip.
The meet's lift queue ("who is next") is the primary signal; the face only confirms it, or finds the athlete when there is
no queue. Disagreement is never resolved silently: it goes to a person.
"""
import math

MIN_SIM = 0.45     # shortcut: untuned, set it on a real meet's footage (ml/README)
MIN_MARGIN = 0.08  # best athlete must beat the second one by this much


def cosine(a, b):
    d = math.sqrt(sum(x * x for x in a)) * math.sqrt(sum(x * x for x in b))
    return sum(x * y for x, y in zip(a, b)) / d if d else 0.0


def face_scores(enrolled, clip_faces):
    """{athlete: mean of the best similarity of each clip frame} -- one blurry frame cannot decide alone."""
    if not clip_faces:
        return {}
    return {
        athlete: sum(max(cosine(f, e) for e in refs) for f in clip_faces) / len(clip_faces)
        for athlete, refs in enrolled.items() if refs
    }


def identify(enrolled, clip_faces, expected=None):
    """-> (status, athlete, score). status: confirmed | face_only | queue_only | conflict | unknown."""
    scores = face_scores(enrolled, clip_faces)
    ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
    face = None
    if ranked and ranked[0][1] >= MIN_SIM and (len(ranked) == 1 or ranked[0][1] - ranked[1][1] >= MIN_MARGIN):
        face = ranked[0]
    if face is None:
        return ('queue_only', expected, 0.0) if expected else ('unknown', None, ranked[0][1] if ranked else 0.0)
    if expected is None:
        return 'face_only', face[0], face[1]
    return ('confirmed' if face[0] == expected else 'conflict'), face[0], face[1]
