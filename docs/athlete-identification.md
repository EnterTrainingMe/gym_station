# Who is lifting? Identifying the athlete in a clip (started 2026-12-16)

Goal: file every clip of a meet under the right athlete without a person tagging each attempt.

## Decision: the queue first, the face only confirms
1. **Lift queue / roster order** (use case 3, `commercial-direction.md`) already says who is on the platform. It is the primary
   signal and needs no biometrics.
2. **Face match** is a second, optional signal: it confirms the queue, fills in when the queue is missing (training in a gym
   mode), and flags a wrong queue. Result statuses in `ml/athlete_match.py`: `confirmed`, `face_only`, `queue_only`,
   `conflict`, `unknown`. **Conflicts and unknowns go to a person**, never resolved silently (a wrong folder in front of the club is worse
   than a slow one).
3. Not needed at all when the athlete claims their own clip by QR (use case 2): they identify themselves.

## Why not "just faces"
- **Legal:** a face template is biometric data used to identify a person = special category under GDPR (art. 9). Needs **explicit,
  separate, opt-in consent** (a checkbox at registration, not buried in the terms), a stated purpose, deletion with the meet,
  and an answer for bystanders (only match against enrolled athletes, never store faces of anyone else, discard embeddings
  of non-matches). Legal review before the first real meet. Some venues / federations may forbid it.
- **Technical:** lifters face the bar, wear a hat, bandana or are filmed from behind or the side; a platform camera may see no
  face at all. Expect face-only coverage to be partial, so the queue stays the backbone.
- **Models:** InsightFace pretrained weights are non-commercial: do not ship them. Candidate with a permissive licence: OpenCV
  zoo YuNet (detector) + SFace (embedder), Apache 2.0 / MIT. Check each licence again before shipping.

## Design (nothing of this is wired to the station yet)
- **Enrolment:** the athlete gives 1-3 photos with explicit consent (ETM app or the meet registration page). Only embeddings
  are kept, in the meet's data, deleted with the meet; the photo is dropped after embedding.
- **Matching:** in the background, after the clip is cut, on the Pi or the phone. A few frames per clip (the start of the
  attempt, when the lifter walks up to the bar), `athlete_match.identify(enrolled, clip_faces, expected=queue_athlete)`.
- **Review screen** for `conflict` / `unknown` / `queue_only`, one tap to fix, and the fix is logged (it is the accuracy metric).
- **Without face recognition** a meet still works: queue + manual correction.

## Built
- `ml/athlete_match.py` + `ml/test_athlete_match.py`: matching rules, pure Python, tested with synthetic embeddings.
  `MIN_SIM` / `MIN_MARGIN` are **untuned guesses**.

## Next
1. Legal check (GDPR art. 9, consent wording, retention) before any real face data.
2. Embedder wrapper (YuNet + SFace through OpenCV) in `ml/`, model files fetched, not committed.
3. Tune thresholds on a consenting group's footage, measure: wrong-folder rate (target 0 unreviewed), share auto-confirmed.
4. Enrolment + review screens (phone), then wire into meet mode.
