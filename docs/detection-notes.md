# Set detection: findings and ideas (paused 2026-12-14)

Goal: log a set without touching the phone (bench, squat, deadlift, no weight detection). Tools: `ml/README.md`.

## Where it stands
- Built: one engine for app and station (`etm_video_metrics`, `bin/station_engine.dart`, cross-compiles to linux-arm64),
  MoveNet extractor matching the phone, export (consent only) + evaluation.
- Exact rep count on 2 friends' phone videos (label = `Video.reps`, unverified; target 90 %):
  bench ~30 % (54 videos), deadlift 79 % (14), squat 78 % (27) with the analysis counter; live counter 31/50/56 %.

## Why bench fails
- MoveNet loses the lifter: wrists lost 25 % at the bottom vs 12 % at the top; in 4 of the worst videos looked at, it
  followed a background person (2), never saw the arms (1) or jumped around (1).
- At least one wrong label (20 reps in an 11 s video).

## Tried on the 52 bench tuning videos (not enough)
| Attempt | Best exact |
|---|---|
| Elbow / shoulder / elbow angle instead of wrists | 46 % (elbow angle) |
| Prefer the biggest person (MoveNet) | no gain |
| RTMPose + person detector (`--model rtmpose`, ~10x slower) | 52 % (test signal), 42 % analysis counter |
| Bar tracker, automatic | plate found on 12/52; 9 of those 12 exact |

## Ideas, most promising first
1. **Tap the plate** then count from the bar: manual plate seed already exists (`BarSpeedSession(seed:)`, app plate
   marker). Untested for counting. Test: mark ~15 bench videos where automatic detection failed. If good, offer it in the
   app when the automatic count is unreliable (opt-in).
2. **Fixed Tapo view**: side-on, whole plate visible, nobody able to stand between; a known plate area could replace the
   tap. Measure on ~30 bench sets before judging the station (phone videos are a harder case).
3. Check labels: fill `ml/data/disagreements.csv` -> `truth.csv` for ~15 bench videos (gives the real ceiling).
4. In-app rep confirmation after a filmed set (verified labels from now on).
5. Server-side RTMPose as an opt-in for bad angles: only if it wins clearly after 1 and 3.
6. Our own bench rep model on keypoints or bar track: needs verified labels first.

## Still to do from the plan
Pi 5 speed test (`extract.py --bench`), session logger (keypoints only, 5-minute files, size cap), exercise check,
start/stop detection, shadow → confirm → auto rollout.
