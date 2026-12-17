# Vision: a TV for your training

The screen in the gym is not a camera monitor, it is a **training TV**. The phone is the remote. The user has everything
needed to correct the next set while learning from the previous ones: direct feedback right after a set.

## Principles (decided 2026-12-09)

1. **Every recording is playable at any time**, like a TV programme: resume the live view, open a recording, go back.
   Recordings are kept 24 h on the Pi (`CLIP_TTL_HOURS`), listed on the phone, deletable.
2. **The screen can be split** (1 or 2 panes; more later). Each pane is either a live camera or a recording, so the user can:
   watch live next to the last set, or compare two previous sets (or two cameras / angles) side by side.
3. **The phone is the only remote.** The screen has no menus to operate (no keyboard, mouse is a fallback). Everything is a
   command from the phone: which pane shows what, layout, play/pause later. A **floating button on the workout's panorama
   view** (when a camera is connected) opens a bottom sheet with the remote, so it is one tap from the workout.
4. **The screen shows the current set like a watch**: exercise, set n/N, weight x reps, rest countdown.
5. **Coach hint**: when JpecTrainer has commented the previous set (its one-line cue, `PoseAnalysis.coachCue`), the screen
   shows it as a hint for the next set.
6. **Measure anything, with or without a bar**: bar speed (VBT) needs a plate/bar; for **bodyweight** movements (air squat is the
   easiest way to debug a movement) the numbers come from the body keypoints (hip speed, reps, tempo).
7. **Measures stay at home**: nothing is uploaded to get numbers; upload is only for sharing/review. **Since 2026-12-17 the Pi
   measures its own clips first** (same engine as the phone, `vbt/`); the phone is the fallback and the place to mark a plate by hand.
   **Exception (decided 2026-12-14): hands-off logging runs on the Pi 5** (find the set, check the exercise, count reps),
   with a phone option if the Pi is too slow. Data and evaluation: `ml/README.md`; findings and open ideas: `detection-notes.md`.

## Later (not built)

- **Live feedback during the set** (coach cues spoken / shown while the user lifts). The current live coach cues do not work
  well yet; this builds on the same screen channel (`setInfo.hint` live) once they are reliable.
- Wake word to start/stop a set; auto-logging by video (exercise classification, rep count, weight detection).
- **Club / competition mode** (idea 2026-12-17, postponed: today's use is one private home gym): every member joins from their own phone and gets
  their own lifts. Ready for it: each clip has an exact time, camera and frame rate. Missing: who lifted (claim by time and platform, or a start
  list in competition), consent to be filmed, guest access without the station token, access from outside the LAN. See `commercial-direction.md` (branch `docs/commercial-direction`).
- Synchronised play/pause/scrub of two panes; 4-pane grid; drawing/annotations on the screen.

## Where it lives

| Piece | Where |
|---|---|
| Screen state (layout + panes) and set info, kept by the station, replayed to every client that connects | `station/src/screen/`, `docs/protocol.md` |
| Pane renderer, set-info overlay | `display/screen/`, `display/setinfo/` |
| Phone remote: state, commands, controls sheet | `enter_training_me/packages/gym_station_remote` |
| FAB on the panorama view, recordings -> screen, set info + hint feed, bodyweight measures | `enter_training_me/lib/features/gym_station/` |
