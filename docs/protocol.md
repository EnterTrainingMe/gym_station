# Station protocol

WebSocket `ws://<pi>:8090/ws?token=TOKEN[&role=display]` (phone and display both connect; the display adds `role=display`). JSON messages.
Every message about a camera carries `cameraId` (ids from `GET /cameras?token=`).

| Direction | Message | Effect |
|---|---|---|
| phone → station | `{type:"startSet", cameraId}` | station timestamps the start; all clients get `recording on` |
| phone → station | `{type:"startSet", cameraId, lift}` | the same during an event: `lift` = whose attempt it is, kept with the clip (see [Event](#event)) |
| phone → station | `{type:"setDone", cameraId, key, label?, sinceMs, reps?, keep?}` | a set was marked done in the app, `sinceMs` = how long ago it may have begun. No Record needed: see [Set clips](#set-clips-no-record-button). The cameras live on the screen are kept, `cameraId` only when none is. A camera recording by hand is left out; ignored during an event |
| station → all | `{type:"setClip", cameraId, key, clipId, reps, startMs?, endMs?}` or `{…, key, code}` | the answer: the clip of that set and the reps found in it (`0` = not found, the clip is the whole stretch). `cameraId` is the camera that saw the set in the running session, not always the one asked for. With `keep`, an `autoClip` comes first, as soon as the clip can be watched |
| phone → station | `{type:"cancelSet", cameraId}` | the recording was started by mistake: stops it, no clip |
| phone → station | `{type:"stopSet", cameraId}` | station cuts clip (start - 2 s pre-roll .. now) on whole buffer segments, so it holds a little more; `clipFailed NO_FOOTAGE` when no recording was in progress (the station restarted) |
| station → all | `{type:"recording", cameraId, on}` | display switches to that camera's live view + REC badge |
| station → all | `{type:"clipReady", cameraId, clipId}` | phone downloads `GET /clips/<clipId>.mp4?token=` |
| station → all | `{type:"session", on, id?, startedAt?, cameras?, warnings?, reason?}` | the **session** switch changed (also sent to every client that connects). `warnings` = `DISK_LOW`, `POSE_UNAVAILABLE`, `POSE_FAILED`; `reason` (when `on:false` and not asked by the user; kept until the next start, also in `GET`/`POST /session`: a full card refuses to start) = `NO_PHONE`, `MAX_DURATION`, `DISK_LOW`. The screen shows "Session recording on" and a red dot next to the name of each live camera being saved; the badge names only what is wrong (a warning, a camera not saving) |
| station → all | `{type:"autoClip", cameraId, clipId}` | the session cut a clip by itself (a set it saw). **Not** `clipReady`: that one answers the phone's own `stopSet`. It appears in `GET /clips` with `auto:true` |
| station → all | `{type:"clipFailed", cameraId, code, error}` | `code` from the table below |
| station → all | `{type:"error", cameraId?, code, error}` | e.g. `startSet` refused because the camera is offline (real reason, not a timeout) |
| station → all | `{type:"status", phones}` | number of connected phones (the display shows the pairing QR at 0) |
| station → client | `{type:"hello", boot}` | first message; a display that sees a new `boot` (station redeployed) reloads its page |
| station → all | `{type:"camerasChanged"}` | a camera was added/removed: refetch `GET /cameras` |
| phone/display → station → all | `{type:"screen", panes:[Pane], pip?, hide?, delay?, debug?}` | what the Pi screen shows: 1 pane, 2 side by side, or 3-4 in a 2x2 grid. `pip` = a camera shown live in a small window over recordings; `hide` = `["pose","speed"]` layers not drawn on recordings; `delay` = seconds (1-150): live panes and the pip play that far behind, from the ring buffer (see [Delayed view](#delayed-view-and-the-camera-clock)), kept when a set starts; `debug:true` = the players' numbers (real delay, buffer, dropped frames, last error) on each pane. The station validates, **keeps it** and replays it to every client that connects |
| station → all | `{type:"overlay", clipId}` | measures were stored for that clip (by the station or the phone): the display redraws them |
| station → all | `{type:"analysis", clipId, state, code?}` | the station's own measuring of a clip: `queued`, `running`, `done`, `failed` (+ `code`). See "Measuring on the station" |
| station → all | `{type:"say", text, lang}` | a word of the rest countdown, on its beat. Sent to everyone whether or not a speaker is connected; a phone that opted in speaks it with its own TTS (the display ignores it). Later live cues use the same message |
| phone → station → all | `{type:"setInfo", info}` | the current-set card on the screen (`info:null` clears it); kept and replayed like `screen` |
| phone → station → all | `{type:"event", event}` | a competition: ranking or lift card on the screen (`event:null` ends it); kept and replayed. See [Event](#event) |
| phone → station | `{type:"privateLift", on}` | an athlete who refused to be filmed is on the platform (see [Event](#event)) |
| phone → station | `{type:"offAir", why:"lift"\|"hand", on}` | hide the platform on the public page (see [Going live](#going-live)) |
| station → all | `{type:"broadcast", on, cameraId?, watchUrl?, startedAt?, hidden?, hand?, lagging?}` | the public page: on air or not, hidden, connection too slow |
| station → all | `{type:"upload", clipId, state}` | `queued`, `sending`, `sent`, `failed` |

Playing a recording: `{type:"playback", pane:0..3|null, action, value?}` (phone → station → display; `pane:null` = every recording on
screen). `action`: `play`, `pause`, `step` (`value` frames, negative = back; pauses), `skip` (`value` seconds from here), `seek` (`value` =
clip time in seconds), `speed` (`value` = rate, 0.1-2). With 2+ recordings on screen they all start together once every one can play, then the first leads and the others are held to it (compared 5x/s: ±0.02 s = nothing, below 0.3 s = speed nudged up to 25 %, above = jump). Two cameras that filmed the same moment are lined up on the clock (`videoStartMs`); two different sets on the start of their set. Positions are clamped to the set's `range`. The display answers `{type:"playhead", panes:[{pane, t, start, end, paused}]}`
when they change (at most 4/s); the station relays and keeps the last one. `GET /clips/:id.mp4` serves byte ranges (needed to seek).

`Pane` = `{kind:"live", cameraId}` or `{kind:"clip", clipId, cameraId?, label?}`. A clip pane loops and draws its own
overlay, so recordings can be compared side by side. Starting a set (`startSet`) switches the screen to that camera's live
view unless it is already shown. If a camera disappears the screen falls back to the first camera, live.

`info` = `{lang?:"en"|"fr"|"pl", exercise, set?:"2/4", weight?:"100 kg", reps?:"5", rpe?, next?:"Squat 5@100kg", restEndsAt?:<epoch ms>, restS?, holdStartedAt?:<epoch ms>, holdS?, hint?}`:
what the Apple Watch app shows, in a column beside the video. The display counts the rest (and a hold) itself; `hint` is the coach's one-line cue for the next set (JpecTrainer's `coachCue` on the previous one). Strings are
trimmed and capped by the station (`hint` 300 chars). Also `tempo` ("3 - 1 - 1 - 0", only when not the default), `format` (the movements of a complex / superset, "Clean + Jerk") and `wearables` ("Belt, Knee sleeves"),
and `loading` = `{bar, collar, plates:[25, 10]}` (kg, plates of ONE side, inside to outside): drawn on the card, during the rest too.

## Event
A weightlifting / powerlifting competition is run by the phone; the station shows and tags, it computes no result and stores no name with a clip.

`event` = `{id, title?, lang?, view:"board"|"lift", columns:[{name:"Snatch", attempts:3}], rows:[{name, total, cells:[{text, state}]}], current?, next:[Lifter]}`,
`state` = `missing`, `pending`, `done`, `failed`. `Lifter` = `{name, exercise?, attempt?:"2/3", weight?:"80 kg", loading?}`; `current` adds `endsAt?`
(epoch ms, the clock) and `result?` (`good`/`no`). `board` = the ranking over the whole screen, with the next athlete's plates; `lift` = the live
camera with a column. `cells` follow the columns, attempt by attempt. At most 100 rows, 12 columns of 10 attempts and 3 `next`.

- **Tag**: `lift` = `{eventId, userId, referenceSetId}`. It is in the clip's sidecar, `clipReady` and `GET /clips`. Without athlete and set it is an
  "Unknown" clip: that is what a running session cuts during an event.
- `GET /clips?event=<id>`: every clip of the event (no limit of 40), each with `upload` (`queued`, `sending`, `sent`, `failed`, or absent).
- `POST /clips/:id/upload` `{uploadUrl, headers}` → 202: the station sends the file itself, one at a time. Only `https://*.r2.cloudflarestorage.com`
  (`HOST_NOT_ALLOWED` otherwise). What was waiting when the station restarted has no `upload`: ask again.
- While an event is set, a session lasts 12 h instead of 4. A clip of an event is kept 7 days, or the usual 24 h once sent.
- `privateLift on:true`: the session cuts nothing of that moment and the day's archive neither keeps it nor the 10 s before. `on:false` ends it
  (so does `event:null`). The live picture on the screen is not touched.

## Going live
`POST /broadcast {on:true, cameraId, by:{id,name}, watchUrl, targets}` puts one camera on a public page; `{on:false}` ends it; `GET /broadcast` = its state.
`targets` = `{playlist, state, segments:[30]}`, each `{uploadUrl, headers}`: signed addresses the phone got from the API (`POST /admin/live-stream`, admins
only), valid 13 h. Only `https://*.r2.cloudflarestorage.com`. Code: `station/src/broadcast/`.

- The ring's finished segments of that camera are sent as they are, then a playlist of the last 6. The 30 names go round (`s07.ts?n=<number>`), so nothing
  has to be cleaned. At most 2 segments wait: a slow network skips footage (`lagging`), it never falls further behind. **The camera does not follow the TV.**
- `state.json`, on change (1 per second at most) and every 15 s: `{onAir, hidden, at, event?, info?}`. `event` = the competition message, without `current`
  while hidden. `info` = `{name, exercise, set, weight, reps, restEndsAt, lang}`, only when the set card comes from the person who went live.
- **Hidden** while any of these lasts, and 10 s more: `privateLift`; `offAir why:"lift"` (filmed for the athlete only); `offAir why:"hand"` (anyone connected).
  No segment that began in that time is sent.
- It starts the session when none runs, and ends with it. Off after a restart of the station.

## Several people on one platform
`setInfo.info.by` and `setDone.by` = `{id, name}`: whose phone it is. The clip keeps it (`by` in `GET /clips`); `POST /clips/:id/claim {by}` ("this is me")
changes it. Two different people heard of within 2 hours = `shared:true` in the session. Then `setDone` stops the session from cutting **only the set
it found** (alone: the whole stretch), so the other lifter's set gets its own clip, and a set found for one person is not proposed to another.

**Overlay** (what the phone measured on a clip, `PUT /clips/:id/overlay`) = `{range?:{start,end}, measures?, pose?}`, every time on
the timeline of the clip the **station** holds (the phone adds its trim offset, so the trimmed video is never re-uploaded).
`range` = the set inside the clip (the screen loops it). `measures` = `{summary?:{reps, meanVelocity, peakVelocity},
series:[{t, v}], unit?}` (default `m/s`; bodyweight movements use `torso/s`). `pose` = `[[t, x1,y1 .. x12,y12]]`, 0..1 of the
frame, `null` when unseen; joints: shoulders, elbows, wrists, hips, knees, ankles (left then right).

**Measuring on the station** (`station/src/analysis/`): each clip filmed here (Stop, or a set the session cut) is measured here,
one at a time, at low priority: skeleton (MoveNet, 10 fps) then bar speed (the phone's own engine, `vbt/`, every frame at 640 px),
else hip speed. The result is the overlay above, with `source:"station"`. A result the phone `PUT`s gets `source:"phone"` and wins:
the station only replaces it on `POST /clips/:id/analyze` (Measure / retry). State, timings and the engine's diagnostics are kept in
`<id>.analysis.json` (survives a restart: a job cut by one is tried once more). Codes: `NOTHING_MEASURED` (nobody and no bar seen),
`ANALYSIS_TIMEOUT` (5 min), `ANALYSIS_UNAVAILABLE` (engine missing), `ANALYSIS_FAILED`. To reproduce a reading on a computer:
`node src/analysis/cli.mjs clip.mp4 [--bench]` (needs ffmpeg, `VBT_BIN`, `POSE_PYTHON`, `POSE_SCRIPT`, `MOVENET_DIR`).
A delayed view draws each measured set of its camera at the moment it replays it (`display/overlay/delayedOverlay.js`).

`GET /clips/:id/overlay` adds what the station knows itself: `videoStartMs` (epoch ms of the clip's first frame), `fps` (of the camera
that filmed it) and, until the phone measured the clip, `range` = the part that was recorded (pre-roll included).

`GET /cameras?token=` → `[{id, name, status, error?, video?}]` (RTSP credentials are never exposed).

## Delayed view and the camera clock
The ring buffer (`station/src/buffer`) keeps an index of every finished segment with its exact wall-clock start: the delayed view, the clips and
everything drawn on them use that one clock. `GET /delayed/:camera.m3u8?token=` = the whole ring (180 s) as a live HLS playlist with `PROGRAM-DATE-TIME`;
the player (`display/live/delayedPlayer.js`) picks the moment `now - delay` itself, so changing the delay is a seek. `404 NO_FOOTAGE` = nothing
buffered yet. A recording longer than the ring keeps its footage, up to 10 minutes. ffmpeg is restarted when it finishes no segment for 15 s.

## HTTP

Auth = `?token=`. Errors are `{code, message}` with the matching HTTP status (message already redacted).

| Route | Auth | |
|---|---|---|
| `GET /ping` | none | `{name:"gym-station", version, cameras, freePct?}` (`freePct` = free disk in %, shown on the screen): lets the phone tell "station unreachable" from "wrong token" |
| `GET /update` | token | `{current, latest, available, requested, state, versions, canInstall}`; `state` = `{state: installing|ok|failed, version, at}`; `versions` = the 10 newest releases, newest first |
| `POST /update` | token | `{version?}`: ask the Pi's updater for the latest release, or exactly that listed one (**older = go back after a bad update**); `409 NO_UPDATE` (not listed, already running, no updater) / `UPDATE_BUSY` (a set is recording) |
| `GET /speaker` | token | `{connected:{mac,name}\|null, devices:[{mac,name,paired,connected}], voices:["en","fr"], volume, muted}`: Bluetooth speakers the Pi knows (keyboards etc. hidden) |
| `PUT /speaker/settings` | token | `{volume?: 0..1, muted?: bool}` (kept across restarts): mute silences the countdown and cues but keeps the connection; `say` while muted = `409 SPEAKER_MUTED` |
| `POST /speaker/scan` | token | 8 s discovery (speaker in pairing mode), then the same body as `GET /speaker` |
| `POST /speaker/connect` | token | `{mac}`: pairs the first time, trusts (the Pi reconnects by itself when that speaker is switched on) and connects: this is the **opt-in**, the chosen address is kept in `data/speaker.json`; `502 SPEAKER_CONNECT_FAILED` |
| `POST /speaker/disconnect` | token | `{mac}`: disconnects, **untrusts** (it will not come back by itself) and clears the choice |
| `POST /speaker/say` | token | `{text, lang?}` (the "test voice" button; later live cues): `{ok}`; `409 SPEAKER_NOT_FOUND` when nothing is connected, `503 SPEECH_FAILED` |
| `GET /pair/info` | loopback only | `{host, port, token, url, svg}`; `url` = `gymstation://pair?host=&port=&token=` (the QR) |
| `GET /cameras` | token | `[{id, name, status: online|connecting|offline, error?: {code, message}, video?: {fps, width, height}}]`; `video` is measured on the camera's own footage and saved per camera: another device or setting is noticed by itself |
| `POST /cameras` | token | `{name, host, user, password, port?, path?}`: probes first, `422 {code}` on failure, `201 {id, name}` |
| `DELETE /cameras/:id` | token | |
| `GET /setup/scan` | token | `[{host}]`: RTSP (port 554) devices on the station's /24 |
| `POST /setup/probe` | token | same body: `{ok:true}` or `{ok:false, code, message}` (always 200) |
| `POST /pair/code` | none | `{code}` (5 digits, shown on the Pi screen) -> `{token}`; 401 `UNAUTHORIZED` if wrong, 429 `RATE_LIMITED` after 5 wrong tries in a minute (whole station) |
| `GET /cameras/:id/snapshot` | token | one JPEG of the live picture (via go2rtc, no extra Tapo session; ~1-2 s, waits for a keyframe): the phone's preview polls it |
| `POST /clips/:id/selection` | token | `{startMs, endMs}`: what the athlete selected, see "Set clips"; `{ok}` (`false` = no proposal for that clip) |
| `DELETE /clips/:id` | token | removes the clip and its metadata: `{ok, existed}` (idempotent) |
| `GET /clips` | token | recent clips, newest first: `[{clipId, cameraId, startedAt, durationS, sizeBytes, videoStartMs?, fps?, auto?, sessionId?, set?, suggested?, analysis?:{state, code?}}]` (`set` = `{key, label?, reps?, found?}`: the set marked done, `found` = reps seen, absent while searching; `suggested` = `{startMs, endMs}` in the clip) (kept 24 h, `CLIP_TTL_HOURS`; swept at boot and daily at 04:00 UTC; sidecar `<id>.json` written at cut) |
| `POST /setup/snapshot` | token | same body as probe: `200 image/jpeg` (one 640 px frame: what the camera sees) or `422 {code}`; also proves the login |
| `GET /session` | token | `{on, id?, startedAt?, cameras?, warnings?}` |
| `POST /session` | token | `{on: true\|false}`: start / stop the session (the visible switch); returns the same body. Idempotent |
| `GET /sessions` | token | past sessions, newest first: `[{id, startedAt, endedAt?, active, sizeBytes, files:["<camera>/kp_<epochMs>.jsonl.gz"]}]` |
| `GET /sessions/:id/events.jsonl` , `GET /sessions/:id/:camera/:file` | token | the data: events (`motion` per second, `setInfo`, `startSet/stopSet`, `clip`, `skip`, `cutFailed`, `stop`), and the keypoint files |
| `DELETE /sessions/:id` | token | `409` while it runs |
| `GET /diagnostics` | token | per camera: status, `video`, `buffer` (`segments`, `bufferedS`, `longestSegmentS`, `restarts`, `lastError`); `display` = the screen's last player numbers; the last 80 log lines |
| `GET /clips/:id.mp4` | token | |
| `PUT` / `GET /clips/:id/overlay` | token | store / read what was measured (≤ 1 MB); `GET` also works on a clip that was never measured |
| `POST /clips/:id/analyze` | token | measure it again on the station, replacing any earlier result: `202`; `404 NO_FOOTAGE`, `503 ANALYSIS_UNAVAILABLE` |
| `POST /clips/import` | token | raw `video/mp4` body (≤ 300 MB; a set filmed by the phone): becomes a clip listed under camera `phone`, so it can be cast like any recording; `{clipId}` (201), `422 CLIP_CUT_FAILED` if unreadable |
| `GET /clips/:id.jpg` | token | 320 px thumbnail (made at the cut, or on first request) |

## Error codes

`CAMERA_UNREACHABLE` (nothing at that IP/port), `CAMERA_AUTH_FAILED` (camera account wrong), `CAMERA_STREAM_NOT_FOUND`
(path), `CAMERA_TIMEOUT`, `STREAM_NOT_BUFFERING` (camera ok, station not recording), `FFMPEG_MISSING`, `NO_FOOTAGE`
(clip range not buffered), `CLIP_CUT_FAILED`, `HOST_NOT_ALLOWED` (not a LAN address), `INVALID_CAMERA`,
`DUPLICATE_CAMERA`, `UNKNOWN_CAMERA`, `RATE_LIMITED`, `NO_UPDATE`, `UPDATE_BUSY`, `INVALID_SPEAKER`, `SPEAKER_NOT_FOUND`, `SPEAKER_CONNECT_FAILED`, `SPEAKER_UNAVAILABLE`, `SPEAKER_MUTED`, `SPEECH_FAILED`, `ANALYSIS_UNAVAILABLE`, `ANALYSIS_FAILED`, `ANALYSIS_TIMEOUT`, `NOTHING_MEASURED`, `UNAUTHORIZED`, `UNKNOWN`. The phone localizes by code; keep it in sync with
`station/src/errors/errors.mjs` and `StationErrorCode` in the Flutter package.

`{type:"displayReport", error?, stats?}` (display → station, not relayed): errors go to `station.jsonl` as `display_error`, numbers (every 10 s) to `GET /diagnostics`, which also lists the station's last 10 measuring jobs (`analysis`).

`{type:'refresh'}` (phone → station → everyone): the screen page reloads, then gets the snapshot (screen, set info, recordings in progress) again.

## Set clips (no Record button)
On `setDone` the station cuts the footage since the set began (15 to 150 s, from the ring buffer, no session needed), reads the
skeleton at 5 fps, and asks the phone's set finder (`station_engine`, `{type:"range"}`) for the chain of movements closest to
`reps` that ends shortly before the tap ("done" is usually tapped right after the set; `ml/eval_range.py` scores it). Only that part (± 2 s) is kept; when nothing is found the whole stretch is, to trim by hand. The clip is `auto`, then
measured like any other. The cut is immediate, the searches run one at a time; one over 5 min is given up.
**Every camera live on the screen is kept**: the one that saw the reps as above, the others as the whole stretch with the same moment in `suggested`. While the screen only plays recordings, the last live cameras count.
**What cannot be the set is left out**, so the phone gets it sooner: nothing before **30 s ahead of the end of the rest** (`setInfo.restEndsAt`, `session/rests.mjs`; almost nobody starts earlier; a set done before its rest ended is not concerned), and with a session on, nothing before the first keypoint of that camera (`session/presence.mjs`). A camera that saw nobody gives no clip; when none did, the answer is `NO_FOOTAGE`.
The phone shows nothing during the workout: `set` and `suggested` stay with the clip (`GET /clips`), to be linked from the recordings, during or after it.

With `keep:true` (the athlete selects by hand in the app) nothing is cut away: the clip is the whole stretch (since the set began + 20 s, 60 to 150 s), the set found is only proposed (`startMs`/`endMs` in the answer, the screen loops it) and the station does not measure it. `POST /clips/:id/selection {startMs, endMs}` records what was selected next to the proposal and the skeleton it was made from, in `data/selections/<clipId>.json.gz` (newest 500), to improve the set finder.

## Speaker and voice
With a Bluetooth speaker connected, the station says the rest countdown (**three, two, one, go**) on the beat of the screen's own
countdown, in `info.lang` (the app's language; `pl` has no voice yet, so it falls back to English). **Opt-in:** the station never connects to, trusts or speaks on a speaker until one is connected from the phone (`GET /speaker` reports only that chosen speaker as connected); a speaker connected by something else is ignored. No chosen speaker connected = silent. Voices are
offline [piper](https://github.com/rhasspy/piper) models (`/opt/voices/<lang>.onnx`); a custom voice is a `data/voices/<lang>.onnx` (+ `.onnx.json`) on the Pi, which wins
over the built-in one. The words are synthesised when the rest starts, so they play with no delay. The remote (phone) does all the setup: there is no keyboard.

## Session (watching without being asked)
`POST /session {on:true}` and the station watches **the cameras live on the screen** (`pip` included; the last live ones while it only plays recordings; the change is immediate, one that goes off is picked up again when it is back) until `{on:false}`, a 15-minute absence of any phone, `SESSION_MAX_HOURS` (4) or a nearly full disk (`MIN_FREE_GB`, 2). It resumes by itself after a reboot if it was alive 10 minutes ago.
- **Keypoints of the whole session**, never video: each camera is decoded once (480 px, 10 fps); `ml/station_pose.py` (MoveNet Lightning) gets 2 frames/s while nothing moves and 10/s
  during a set (and only 2/s above 80 °C). Files `data/sessions/<id>/<camera>/kp_<epochMs>.jsonl.gz`, one per 5 minutes: first line `{"header":{v,camera,model,aspect,startMs}}`,
  then `{"t":epochMs,"p":[x,y,likelihood]*33 | null}` (the phone's landmark layout; `null` = nobody seen = rest).
- **Video only where something moved.** Motion = share of changed pixels per second (`session/motion.mjs`), turned into intervals by `session/activity.mjs`: active above `max(0.4 %, 3 x the quiet floor)`,
  pauses under 20 s keep one clip, fewer than 4 active seconds is someone walking past, 8 s kept before and after, a burst is cut every 100 s. While the rest timer (`setInfo.restEndsAt`) is
  15 s from its end up to 90 s after it, the threshold is x0.6 (a set is likely to start). Movement during the rest, until 30 s before its end, gives no clip (not on a shared platform nor in an event), nor does a moment without a single keypoint. The interval is cut from the ring buffer (copy codec, nothing re-encoded) as soon as it is over; the ring buffer
  drops everything else after 180 s. A set the phone recorded by hand is not cut again.
- **Archive (replay today's session):** while a session runs, every finished ring segment is hard-linked (no extra copy) into `data/archive/<camera>/<startMs>_<durMs>.ts`; everything that ended before the last local midnight is deleted (at boot and hourly), thumbnails included. Disk: below 1.5× `MIN_FREE_GB` free, the session tick (30 s) deletes the oldest archived segments, all cameras, until 1.75× is free (a bigger margin emptied the archive on a nearly full card); `DISK_LOW` (cuts skipped, then the session stops) only happens once the archive is empty.
  `GET /archive/activity?camera=` → `{fromMs,toMs,bucketMs,levels:[0..100],peaks:[epoch ms]}`: motion per 20 s since the archive starts (from the session event files), for the timeline bars and "previous/next activity". `GET /archive` → `{cameras:{id:{fromMs,toMs,spans:[{fromMs,toMs}]}}}` (what the timeline can show), `GET /archive/:camera.m3u8?from=&to=` (VOD HLS, epoch ms, with `PROGRAM-DATE-TIME`), `GET /archive/:camera/thumb/:ms.jpg` (frame on a 10 s grid, cached), segments under `/archive/:camera/<start>_<dur>.ts`. All with the token in the query. 404 `NO_FOOTAGE` outside the archive.
- **Freeze / frame by frame:** `screen.at` (epoch ms, only with live panes) pauses the delayed view on that wall-clock moment (it implies `delay >= 1`; the playlist is asked `?from=at-30 s` so the footage cannot slide away). `{type:"playback", action:"step", value:±1}` then moves every frozen live pane by one frame (media time, `fps` of the camera from `GET /cameras`); the display answers `{type:"freeze", at}` and the station echoes the new `screen.at` to everyone. Removing `at` (with the `delay` to resume at) plays again.
- **Keep a moment:** `POST /archive/clip {cameraId, fromMs, toMs}` (at most 5 min) cuts that range, plus the usual 2 s pre-roll and whole segments, from the archive into a normal clip (`{clipId}`; listed, downloadable, castable like any other).
- **Cleaning:** automatic clips: 24 h (`CLIP_TTL_HOURS`) and at most `AUTO_CLIPS_MAX_GB` (3), oldest first; sessions: `SESSION_TTL_DAYS` (14) and `SESSIONS_MAX_MB` (1000), oldest first, never the running one.
  Both run at boot and every 6 h; the cap is also applied after every cut. Without a disk reserve no clip is cut (`DISK_LOW`).
- If the pose worker is missing or keeps crashing the session goes on with video only (`POSE_UNAVAILABLE` / `POSE_FAILED`).


## Live rep counter (session on)
The session's pose worker also prints each keypoint frame; the station feeds them to `vbt/station_engine` (the app's live coach
engine: arms when the lifter is in the start posture and still, counts reps, tells the phase). Lifts: `bench`, `squat`, `deadlift`
(a bodyweight squat is a squat); any other exercise is not counted. Which lift: the exercise of the current `setInfo`
(`lift: auto`), or the one picked on the phone.

| | |
|---|---|
| WS `{type:'live', cameraId, lift, reps, phase, armed}` | every rep and phase change; `phase` = `ready`, `down`, `up`, `top`. The screen shows it (big number + phase name), phones show it in Settings |
| `GET /live` | `{lift: auto\|off\|bench\|squat\|deadlift, cue, counting:[…live messages]}` |
| `POST /live {lift?, cue?}` | saved in `data/live-coach.json`; a change restarts the count |

A new set (`setInfo.set` or exercise changes) restarts the count. One generic spoken line per lift is said once per set, after the 2nd rep
(`cue`, on the phones' voice and the Bluetooth speaker like the rest countdown); `cueFor()` in `live/coach.mjs` is where situation-based cues go later.
