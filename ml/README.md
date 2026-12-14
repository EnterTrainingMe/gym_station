# Rep counter / exercise detection data

    python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt
    .venv/bin/python export.py     # keypoints of consenting users' videos -> data/ (gitignored)
    .venv/bin/python eval.py       # exact / ±1 rep count per lift and counter
    .venv/bin/python -m unittest

- `extract.py`: MoveNet + the phone app's crop logic (models read from `../../enter_training_me/assets/models`).
  Parity with the phone (2026-12-14, 6 videos): median joint gap 0.4-1.8 % of the picture.
  Pi speed test: `python extract.py clip.mp4 --model lightning --bench` (pass a `.tflite` path as `--model` there).
- Rep counting itself is Dart, shared with the app: `etm_video_metrics` (`bin/station_engine.dart`).
  For the Pi: `dart compile exe bin/station_engine.dart --target-os linux --target-arch arm64 -o station_engine`.
- Only videos of users with training consent are exported (Settings in the app, `PUT /videos/training-consent`).

## Stronger detector (opt-in, `--model rtmpose`)

`pip install -r requirements-rtm.txt`; weights (~150 MB) go to `~/.cache/rtmlib`. 52 phone bench videos (2026-12-14):
best exact rep count 42 % with the analysis counter (MoveNet 29 %), live counter unchanged at ~31 %, about 10x slower
(51 ms/frame on the Mac). Not enough on its own.
