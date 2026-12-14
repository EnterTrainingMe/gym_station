"""Keypoint dataset from prod videos: consenting users only, videos are deleted after extraction.

    .venv/bin/python export.py          # bench / squat / deadlift
    .venv/bin/python export.py --all    # every exercise (classifier "other" class)

Read-only on the DB. Re-running only extracts what is missing, and drops the
tracks of users who have since withdrawn their consent.
"""
import argparse
import json
import pathlib
import re
import subprocess
import tempfile
import urllib.request

from extract import Detector, extract

DATA = pathlib.Path(__file__).parent / "data"
SSH = ["ssh", "-o", "BatchMode=yes", "root@147.93.63.253", "cd /tmp; sudo -u postgres psql -d etm_prod -At"]
# The repo rule: any dataset export filters on videoTrainingConsentAt.
QUERY = """
select json_build_object('id', v.id, 'userId', v."userId", 'url', v.url, 'reps', v.reps,
  'exercise', coalesce(c.name, r.name, v."exoName"), 'angle', coalesce(v."cameraAngle", v."aiCameraAngle"),
  'date', coalesce(v."recordedAt", v."createdAt")::date)
from "Video" v
join "User" u on u.id = v."userId" and u."videoTrainingConsentAt" is not null
left join "ExerciseReference" r on r.id = v."exerciseReferenceId"
left join "ExerciseReference" c on c.id = r."canonicalId"
where v.status = 'ready';
"""
# Same exclusions as the app's live_lift_of.dart: other movements, other rep signal.
EXCLUDED = re.compile(r"pistol|fente|lunge|split|bulgar|hack|sissy|romanian|roumain|rdl|stiff|jambes tendues", re.I)
LIFTS = {"bench": r"bench|développé couché", "deadlift": r"deadlift|soulevé de terre", "squat": r"squat"}


def lift_of(name):
    if not name or EXCLUDED.search(name):
        return None
    return next((lift for lift, pattern in LIFTS.items() if re.search(pattern, name, re.I)), None)


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--all", action="store_true")
    everything = args.parse_args().all

    out = subprocess.run(SSH, input=QUERY, capture_output=True, text=True, check=True).stdout
    videos = [json.loads(line) for line in out.splitlines() if line.startswith("{")]
    for v in videos:
        v["lift"] = lift_of(v["exercise"])

    tracks = DATA / "tracks"
    tracks.mkdir(parents=True, exist_ok=True)
    allowed = {str(v["id"]) for v in videos}
    for track in tracks.glob("*.json"):
        if track.stem not in allowed:
            track.unlink()
    wanted = [v for v in videos if everything or v["lift"]]
    (DATA / "videos.json").write_text(json.dumps(wanted, ensure_ascii=False))
    if not videos:
        print("No video: nobody has switched on training consent (Video.reps labels stay unused until then).")
        return

    todo = [v for v in wanted if not (tracks / f"{v['id']}.json").exists()]
    print(f"{len(wanted)} videos, {len(todo)} to extract")
    for i, v in enumerate(todo, 1):
        try:
            with tempfile.NamedTemporaryFile(suffix=".mp4") as video:
                request = urllib.request.Request(v["url"], headers={"User-Agent": "etm-ml"})
                with urllib.request.urlopen(request, timeout=120) as response:
                    video.write(response.read())
                video.flush()
                result = extract(video.name, Detector())
            partial = tracks / f"{v['id']}.tmp"
            partial.write_text(json.dumps(result, separators=(",", ":")))
            partial.rename(tracks / f"{v['id']}.json")
            print(f"{i}/{len(todo)} video {v['id']} {v['exercise']}")
        except Exception as error:  # one bad video must not stop the run
            print(f"{i}/{len(todo)} video {v['id']} skipped: {error}")


if __name__ == "__main__":
    main()
