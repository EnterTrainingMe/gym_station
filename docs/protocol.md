# Station protocol

WebSocket `ws://<pi>:8090/ws?token=TOKEN[&role=display]` (phone and display both connect; the display adds `role=display`). JSON messages.
Every message about a camera carries `cameraId` (ids from `GET /cameras?token=`).

| Direction | Message | Effect |
|---|---|---|
| phone → station | `{type:"startSet", cameraId}` | station timestamps the start; all clients get `recording on` |
| phone → station | `{type:"stopSet", cameraId}` | station cuts clip (start - 2 s pre-roll .. now) |
| station → all | `{type:"recording", cameraId, on}` | display switches to that camera's live view + REC badge |
| station → all | `{type:"clipReady", cameraId, clipId}` | phone downloads `GET /clips/<clipId>.mp4?token=` |
| station → all | `{type:"clipFailed", cameraId, code, error}` | `code` from the table below |
| station → all | `{type:"error", cameraId?, code, error}` | e.g. `startSet` refused because the camera is offline (real reason, not a timeout) |
| station → all | `{type:"status", phones}` | number of connected phones (the display shows the pairing QR at 0) |
| station → client | `{type:"hello", boot}` | first message; a display that sees a new `boot` (station redeployed) reloads its page |
| station → all | `{type:"camerasChanged"}` | a camera was added/removed: refetch `GET /cameras` |
| phone/display → station → all | `{type:"screen", panes:[Pane], pip?, hide?, delay?}` | what the Pi screen shows: 1 pane, 2 side by side, or 3-4 in a 2x2 grid. `pip` = a camera shown live in a small window over recordings; `hide` = `["pose","speed"]` layers not drawn on recordings; `delay` = seconds (1-150): live panes and the pip play that far behind, from the ring buffer (`GET /delayed/:camera.m3u8?delay=N&token=`, HLS, no re-encode), kept when a set starts. The station validates, **keeps it** and replays it to every client that connects |
| station → all | `{type:"overlay", clipId}` | the phone stored measures for that clip: the display redraws them |
| station → all | `{type:"say", text, lang}` | a word of the rest countdown, on its beat. Sent to everyone whether or not a speaker is connected; a phone that opted in speaks it with its own TTS (the display ignores it). Later live cues use the same message |
| phone → station → all | `{type:"setInfo", info}` | the current-set card on the screen (`info:null` clears it); kept and replayed like `screen` |

Playing a recording: `{type:"playback", pane:0..3|null, action, value?}` (phone → station → display; `pane:null` = every recording on
screen). `action`: `play`, `pause`, `step` (`value` frames, negative = back; pauses), `skip` (`value` seconds from here), `seek` (`value` =
clip time in seconds), `speed` (`value` = rate, 0.1-2). With 2+ recordings on screen they all start together once every one can play, then the first leads and the others are held to its position (compared 5x/s: ±0.02 s = nothing, below 0.3 s = speed nudged up to 25 %, above = jump), so both cameras show the same moment. Positions are clamped to the set's `range`. The display answers `{type:"playhead", panes:[{pane, t, start, end, paused}]}`
when they change (at most 4/s); the station relays and keeps the last one. `GET /clips/:id.mp4` serves byte ranges (needed to seek).

`Pane` = `{kind:"live", cameraId}` or `{kind:"clip", clipId, cameraId?, label?}`. A clip pane loops and draws its own
overlay, so recordings can be compared side by side. Starting a set (`startSet`) switches the screen to that camera's live
view unless it is already shown. If a camera disappears the screen falls back to the first camera, live.

`info` = `{lang?:"en"|"fr"|"pl", exercise, set?:"2/4", weight?:"100 kg", reps?:"5", rpe?, next?:"Squat 5@100kg", restEndsAt?:<epoch ms>, restS?, holdStartedAt?:<epoch ms>, holdS?, hint?}`:
what the Apple Watch app shows, in a column beside the video. The display counts the rest (and a hold) itself; `hint` is the coach's one-line cue for the next set (JpecTrainer's `coachCue` on the previous one). Strings are
trimmed and capped by the station (`hint` 300 chars). Also `tempo` ("3 - 1 - 1 - 0", only when not the default), `format` (the movements of a complex / superset, "Clean + Jerk") and `wearables` ("Belt, Knee sleeves").

**Overlay** (what the phone measured on a clip, `PUT /clips/:id/overlay`) = `{range?:{start,end}, measures?, pose?}`, every time on
the timeline of the clip the **station** holds (the phone adds its trim offset, so the trimmed video is never re-uploaded).
`range` = the set inside the clip (the screen loops it). `measures` = `{summary?:{reps, meanVelocity, peakVelocity},
series:[{t, v}], unit?}` (default `m/s`; bodyweight movements use `torso/s`). `pose` = `[[t, x1,y1 .. x12,y12]]`, 0..1 of the
frame, `null` when unseen; joints: shoulders, elbows, wrists, hips, knees, ankles (left then right).

`GET /cameras?token=` → `[{id, name}]` (RTSP credentials are never exposed).

## HTTP

Auth = `?token=`. Errors are `{code, message}` with the matching HTTP status (message already redacted).

| Route | Auth | |
|---|---|---|
| `GET /ping` | none | `{name:"gym-station", version, cameras}`: lets the phone tell "station unreachable" from "wrong token" |
| `GET /update` | token | `{current, latest, available, requested, state}`; `state` = `{state: installing|ok|failed, version, at}` |
| `POST /update` | token | ask the Pi's updater for the latest release; `409 NO_UPDATE` / `UPDATE_BUSY` (a set is recording) |
| `GET /speaker` | token | `{connected:{mac,name}\|null, devices:[{mac,name,paired,connected}], voices:["en","fr"], volume, muted}`: Bluetooth speakers the Pi knows (keyboards etc. hidden) |
| `PUT /speaker/settings` | token | `{volume?: 0..1, muted?: bool}` (kept across restarts): mute silences the countdown and cues but keeps the connection; `say` while muted = `409 SPEAKER_MUTED` |
| `POST /speaker/scan` | token | 8 s discovery (speaker in pairing mode), then the same body as `GET /speaker` |
| `POST /speaker/connect` | token | `{mac}`: pairs the first time, trusts (the Pi reconnects by itself when that speaker is switched on) and connects: this is the **opt-in**, the chosen address is kept in `data/speaker.json`; `502 SPEAKER_CONNECT_FAILED` |
| `POST /speaker/disconnect` | token | `{mac}`: disconnects, **untrusts** (it will not come back by itself) and clears the choice |
| `POST /speaker/say` | token | `{text, lang?}` (the "test voice" button; later live cues): `{ok}`; `409 SPEAKER_NOT_FOUND` when nothing is connected, `503 SPEECH_FAILED` |
| `GET /pair/info` | loopback only | `{host, port, token, url, svg}`; `url` = `gymstation://pair?host=&port=&token=` (the QR) |
| `GET /cameras` | token | `[{id, name, status: online|connecting|offline, error?: {code, message}}]` |
| `POST /cameras` | token | `{name, host, user, password, port?, path?}`: probes first, `422 {code}` on failure, `201 {id, name}` |
| `DELETE /cameras/:id` | token | |
| `GET /setup/scan` | token | `[{host}]`: RTSP (port 554) devices on the station's /24 |
| `POST /setup/probe` | token | same body: `{ok:true}` or `{ok:false, code, message}` (always 200) |
| `POST /pair/code` | none | `{code}` (5 digits, shown on the Pi screen) -> `{token}`; 401 `UNAUTHORIZED` if wrong, 429 `RATE_LIMITED` after 5 wrong tries in a minute (whole station) |
| `GET /cameras/:id/snapshot` | token | one JPEG of the live picture (via go2rtc, no extra Tapo session; ~1-2 s, waits for a keyframe): the phone's preview polls it |
| `DELETE /clips/:id` | token | removes the clip and its metadata: `{ok, existed}` (idempotent) |
| `GET /clips` | token | recent clips, newest first: `[{clipId, cameraId, startedAt, durationS, sizeBytes}]` (kept 24 h, `CLIP_TTL_HOURS`; swept at boot and daily at 04:00 UTC; sidecar `<id>.json` written at cut) |
| `POST /setup/snapshot` | token | same body as probe: `200 image/jpeg` (one 640 px frame: what the camera sees) or `422 {code}`; also proves the login |
| `GET /diagnostics` | token | camera status + last 80 log lines |
| `GET /clips/:id.mp4` | token | |
| `PUT` / `GET /clips/:id/overlay` | token | store / read what the phone measured (≤ 1 MB) |
| `POST /clips/import` | token | raw `video/mp4` body (≤ 300 MB; a set filmed by the phone): becomes a clip listed under camera `phone`, so it can be cast like any recording; `{clipId}` (201), `422 CLIP_CUT_FAILED` if unreadable |
| `GET /clips/:id.jpg` | token | 320 px thumbnail (made at the cut, or on first request) |

## Error codes

`CAMERA_UNREACHABLE` (nothing at that IP/port), `CAMERA_AUTH_FAILED` (camera account wrong), `CAMERA_STREAM_NOT_FOUND`
(path), `CAMERA_TIMEOUT`, `STREAM_NOT_BUFFERING` (camera ok, station not recording), `FFMPEG_MISSING`, `NO_FOOTAGE`
(clip range not buffered), `CLIP_CUT_FAILED`, `HOST_NOT_ALLOWED` (not a LAN address), `INVALID_CAMERA`,
`DUPLICATE_CAMERA`, `UNKNOWN_CAMERA`, `RATE_LIMITED`, `NO_UPDATE`, `UPDATE_BUSY`, `INVALID_SPEAKER`, `SPEAKER_NOT_FOUND`, `SPEAKER_CONNECT_FAILED`, `SPEAKER_UNAVAILABLE`, `SPEAKER_MUTED`, `SPEECH_FAILED`, `UNAUTHORIZED`, `UNKNOWN`. The phone localizes by code; keep it in sync with
`station/src/errors/errors.mjs` and `StationErrorCode` in the Flutter package.

`{type:'refresh'}` (phone → station → everyone): the screen page reloads, then gets the snapshot (screen, set info, recordings in progress) again.

## Speaker and voice
With a Bluetooth speaker connected, the station says the rest countdown (**three, two, one, go**) on the beat of the screen's own
countdown, in `info.lang` (the app's language; `pl` has no voice yet, so it falls back to English). **Opt-in:** the station never connects to, trusts or speaks on a speaker until one is connected from the phone (`GET /speaker` reports only that chosen speaker as connected); a speaker connected by something else is ignored. No chosen speaker connected = silent. Voices are
offline [piper](https://github.com/rhasspy/piper) models (`/opt/voices/<lang>.onnx`); a custom voice is a `data/voices/<lang>.onnx` (+ `.onnx.json`) on the Pi, which wins
over the built-in one. The words are synthesised when the rest starts, so they play with no delay. The remote (phone) does all the setup: there is no keyboard.
