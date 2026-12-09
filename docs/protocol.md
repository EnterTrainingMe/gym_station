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
| station → all | `{type:"camerasChanged"}` | a camera was added/removed: refetch `GET /cameras` |
| phone → display | `{type:"playClip", cameraId, clipId}` | display plays the clip (looped) |
| phone → display | `{type:"showMeasures", cameraId, clipId, measures, range?}` | clip + velocity chart with playhead; `range:{start,end}` (s on the clip) loops only the set |
| phone → display | `{type:"live", cameraId}` | back to live view |

`measures` = `{ summary?: {reps, meanVelocity, peakVelocity}, series: [{t, v}] }` (t seconds from clip start, v m/s).
`t` is on the timeline of the clip the **station** holds (the phone adds its trim offset), so the phone never re-uploads
the trimmed video. The phone converts its analysis output into this shape; the display knows nothing about the analysis code.

`GET /cameras?token=` → `[{id, name}]` (RTSP credentials are never exposed).

## HTTP

Auth = `?token=`. Errors are `{code, message}` with the matching HTTP status (message already redacted).

| Route | Auth | |
|---|---|---|
| `GET /ping` | none | `{name:"gym-station", version, cameras}`: lets the phone tell "station unreachable" from "wrong token" |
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

## Error codes

`CAMERA_UNREACHABLE` (nothing at that IP/port), `CAMERA_AUTH_FAILED` (camera account wrong), `CAMERA_STREAM_NOT_FOUND`
(path), `CAMERA_TIMEOUT`, `STREAM_NOT_BUFFERING` (camera ok, station not recording), `FFMPEG_MISSING`, `NO_FOOTAGE`
(clip range not buffered), `CLIP_CUT_FAILED`, `HOST_NOT_ALLOWED` (not a LAN address), `INVALID_CAMERA`,
`DUPLICATE_CAMERA`, `UNKNOWN_CAMERA`, `RATE_LIMITED`, `UNAUTHORIZED`, `UNKNOWN`. The phone localizes by code; keep it in sync with
`station/src/errors/errors.mjs` and `StationErrorCode` in the Flutter package.
