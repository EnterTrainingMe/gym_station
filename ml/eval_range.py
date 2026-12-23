"""Score the station's set finder on the situation it really meets: a long window that ends when "done" is tapped.

    python3 eval_range.py [--dump]

Each window is built from the labelled tracks (export.py + extract.py): an earlier set of the same lift, a rest with somebody
walking about, plates being loaded, the set asked for, then a few seconds until the tap. Synthetic joins: good for comparing two versions of the
finder, not a promise for the gym (data/selections on the Pi is that).
found = the proposal is mostly the right set and covers most of it.
"""
import json
import math
import random
import subprocess
import sys

from eval import DATA, ENGINE, ENGINE_PACKAGE, held_out

FPS_STEP_MS = 200  # the station reads 5 frames a second
WRISTS = (15, 16)


def load(video):
    track = json.loads((DATA / "tracks" / f"{video['id']}.json").read_text())
    frames, next_t = [], 0
    for f in track["frames"]:
        if f["t"] >= next_t:
            frames.append(f)
            next_t = f["t"] + FPS_STEP_MS
    return {**track, "frames": frames}


def moved(points, dx=0.0, wrist_dy=0.0):
    out = list(points)
    for i in range(33):
        out[3 * i] += dx
        if i in WRISTS:
            out[3 * i + 1] += wrist_dy
    return out


def pause(rng, pose, ms, kind):
    """Someone standing, walking across, or loading plates (arms up and down, irregular)."""
    frames, phase, period = [], 0.0, 2500
    for t in range(0, ms, FPS_STEP_MS):
        if rng.random() < 0.02:
            period = rng.uniform(1200, 5000)
        phase += 2 * math.pi * FPS_STEP_MS / period
        dx = rng.gauss(0, 0.003)
        dy = rng.gauss(0, 0.003)
        if kind == "walk":
            dx += 0.2 * math.sin(phase / 2)
            dy += 0.02 * math.sin(phase * 2)
        elif kind == "load":
            dy += 0.08 * (1 - math.cos(phase))
        frames.append({"t": t, "p": moved(pose, dx, dy)})
    return frames


def window(rng, target, before):
    """(message frames, duration, start, end of the set asked for)"""
    pose = next(f["p"] for f in target["frames"] if f.get("p"))
    parts = []
    if before and rng.random() < 0.5:
        parts.append(before["frames"])
        parts.append(pause(rng, pose, rng.randrange(8_000, 40_000), "still"))
    parts.append(pause(rng, pose, rng.randrange(4_000, 20_000), rng.choice(["walk", "load"])))
    parts.append(pause(rng, pose, rng.randrange(1_000, 6_000), "still"))
    parts.append(target["frames"])
    parts.append(pause(rng, pose, rng.randrange(1_000, 5_000), "still"))
    parts.append(pause(rng, pose, rng.randrange(1_000, 8_000), "walk"))  # racked, walks to the phone
    if rng.random() < 0.2:  # tapped late
        parts.append(pause(rng, pose, rng.randrange(10_000, 45_000), "still"))
    frames, t0, start, end = [], 0, 0, 0
    for part in parts:
        if part is target["frames"]:
            start = t0
        for f in part:
            frames.append({"t": t0 + f["t"], "p": f.get("p")})
        t0 = frames[-1]["t"] + FPS_STEP_MS
        if part is target["frames"]:
            end = t0
    return frames, t0, start, end


def main():
    videos = [v for v in json.loads((DATA / "videos.json").read_text())
              if v["lift"] and v["reps"] and (DATA / "tracks" / f"{v['id']}.json").exists()]
    tracks = {v["id"]: load(v) for v in videos}
    rng, cases = random.Random(7), []
    for v in videos:
        # Same lift, same split: nothing of a held-out video is seen while tuning.
        others = [o for o in videos if o["lift"] == v["lift"] and o["id"] != v["id"] and held_out(o) == held_out(v)
                  and abs(tracks[o["id"]]["aspect"] - tracks[v["id"]]["aspect"]) < 0.1]
        for _ in range(3):
            before = tracks[rng.choice(others)["id"]] if others else None
            cases.append((v, *window(rng, tracks[v["id"]], before)))

    ENGINE.parent.mkdir(exist_ok=True)
    subprocess.run(["dart", "compile", "exe", "bin/station_engine.dart", "-o", str(ENGINE)], cwd=ENGINE_PACKAGE, check=True, capture_output=True)
    lines = [json.dumps({"type": "range", "aspect": tracks[v["id"]]["aspect"], "durationMs": d, "reps": v["reps"], "frames": f})
             for v, f, d, _, _ in cases]
    out = subprocess.run([str(ENGINE)], input="\n".join(lines), capture_output=True, text=True, check=True)

    scores = {}
    for (v, _, _, start, end), line in zip(cases, out.stdout.splitlines()):
        r = json.loads(line)
        hit = near = False
        if r["startMs"] is not None:
            common = max(0, min(end, r["endMs"]) - max(start, r["startMs"]))
            near = common > 0
            hit = common >= 0.5 * (end - start) and common >= 0.7 * (r["endMs"] - r["startMs"])
        if "--dump" in sys.argv and not hit and not held_out(v):
            print(v["id"], v["lift"], v["reps"], (start, end), (r["startMs"], r["endMs"], r["reps"]), r.get("signal"))
        for lift in (v["lift"], "all"):
            scores.setdefault((lift, "held-out" if held_out(v) else "tune"), []).append((hit, near, r["startMs"] is not None))
    print(f"{'lift':9} {'split':9} {'n':>4} {'found':>6} {'touch':>6} {'answer':>6}")
    for (lift, split), rows in sorted(scores.items()):
        print(f"{lift:9} {split:9} {len(rows):4} " + " ".join(f"{sum(c) / len(rows):6.0%}" for c in zip(*rows)))


if __name__ == "__main__":
    main()
