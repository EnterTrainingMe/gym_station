# Station protocol

WebSocket `ws://<pi>:8080/ws?token=TOKEN` (phone and display both connect). JSON messages.
Every message about a camera carries `cameraId` (ids from `GET /cameras?token=`).

| Direction | Message | Effect |
|---|---|---|
| phone → station | `{type:"startSet", cameraId}` | station timestamps the start; all clients get `recording on` |
| phone → station | `{type:"stopSet", cameraId}` | station cuts clip (start - 2 s pre-roll .. now) |
| station → all | `{type:"recording", cameraId, on}` | display switches to that camera's live view + REC badge |
| station → all | `{type:"clipReady", cameraId, clipId}` | phone downloads `GET /clips/<clipId>.mp4?token=` |
| station → all | `{type:"clipFailed", cameraId, error}` | |
| phone → display | `{type:"playClip", cameraId, clipId}` | display plays the clip (looped) |
| phone → display | `{type:"showMeasures", cameraId, clipId, measures, range?}` | clip + velocity chart with playhead; `range:{start,end}` (s on the clip) loops only the set |
| phone → display | `{type:"live", cameraId}` | back to live view |

`measures` = `{ summary?: {reps, meanVelocity, peakVelocity}, series: [{t, v}] }` (t seconds from clip start, v m/s).
`t` is on the timeline of the clip the **station** holds (the phone adds its trim offset), so the phone never re-uploads
the trimmed video. The phone converts its analysis output into this shape; the display knows nothing about the analysis code.

`GET /cameras?token=` → `[{id, name}]` (RTSP credentials are never exposed).
