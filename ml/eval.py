"""Score every rep counter against the labels, per lift.

    .venv/bin/python eval.py

A label is Video.reps (copied from the done set, possibly the planned number)
unless you typed the true count in data/truth.csv (copy the rows of
data/disagreements.csv there and fill `true_reps`).
"""
import csv
import hashlib
import json
import pathlib
import subprocess

ML = pathlib.Path(__file__).parent
DATA = ML / "data"
ENGINE_PACKAGE = ML.parents[1] / "enter_training_me/packages/etm_video_metrics"
ENGINE = ML / "bin/station_engine"
COUNTERS = ("metrics", "setRange", "live")


def held_out(video):
    """~20 % of sessions (person + day) never used to tune a counter."""
    key = f"{video['userId']}:{video['date']}".encode()
    return hashlib.sha1(key).digest()[0] % 5 == 0


def score(rows):
    """rows = [(label, counted)] -> (exact share, within-one share)."""
    exact = sum(label == counted for label, counted in rows)
    near = sum(abs(label - counted) <= 1 for label, counted in rows)
    return exact / len(rows), near / len(rows)


def count_all(videos):
    ENGINE.parent.mkdir(exist_ok=True)
    subprocess.run(["dart", "compile", "exe", "bin/station_engine.dart", "-o", str(ENGINE)],
                   cwd=ENGINE_PACKAGE, check=True, capture_output=True)
    messages = []
    for v in videos:
        track = json.loads((DATA / "tracks" / f"{v['id']}.json").read_text())
        messages.append(json.dumps({"type": "count", "lift": v["lift"], "aspect": track["aspect"],
                                    "durationMs": track["durationMs"], "frames": track["frames"]}))
    out = subprocess.run([str(ENGINE)], input="\n".join(messages), capture_output=True, text=True, check=True)
    return [json.loads(line) for line in out.stdout.splitlines()]


def main():
    videos = [v for v in json.loads((DATA / "videos.json").read_text())
              if v["lift"] and (DATA / "tracks" / f"{v['id']}.json").exists()]
    if not videos:
        print("Nothing to score: run export.py first (needs training consent).")
        return
    truth_file = DATA / "truth.csv"
    truth = {}
    if truth_file.exists():
        with truth_file.open() as f:
            truth = {int(r["video_id"]): int(r["true_reps"]) for r in csv.DictReader(f) if r["true_reps"].strip()}

    scores, disagreements = {}, []
    for v, counts in zip(videos, count_all(videos)):
        label = truth.get(v["id"], v["reps"])
        if not label:
            continue
        split = "held-out" if held_out(v) else "tune"
        for counter in COUNTERS:
            scores.setdefault((v["lift"], split, counter), []).append((label, counts[counter]))
        if v["id"] not in truth and any(counts[c] != label for c in COUNTERS):
            disagreements.append([v["id"], v["lift"], label, *(counts[c] for c in COUNTERS), v["url"], ""])

    print(f"{'lift':9} {'split':9} {'counter':9} {'n':>4} {'exact':>6} {'±1':>6}")
    for (lift, split, counter), rows in sorted(scores.items()):
        exact, near = score(rows)
        print(f"{lift:9} {split:9} {counter:9} {len(rows):4} {exact:6.0%} {near:6.0%}")
    with (DATA / "disagreements.csv").open("w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["video_id", "lift", "label", *COUNTERS, "url", "true_reps"])
        writer.writerows(disagreements)
    print(f"\n{len(disagreements)} videos to check: {DATA / 'disagreements.csv'}")


if __name__ == "__main__":
    main()
