# Gym Station

Tapo camera(s) → Raspberry Pi → screen, remote-controlled from the ETM phone app.

| Folder | Feature |
|---|---|
| `cameras.json` | which cameras exist (copy `cameras.example.json`, not committed) |
| `station/src/cameras` | load + validate cameras, public view |
| `station/src/live` | go2rtc registration: one RTSP session per Tapo, WebRTC + re-stream |
| `station/src/buffer` | per-camera ffmpeg ring buffer (3 min of 2 s segments) |
| `station/src/clips` | cut a clip from the buffer, clip cleanup |
| `station/src/realtime` | WebSocket hub + message handling ([protocol](docs/protocol.md)) |
| `station/src/http` | `/cameras`, `/clips/:id.mp4`, static display |
| `display/live` `playback` `measures` `realtime` | the screen page, one folder per feature |

## Run (on the Pi)
```
cp cameras.example.json cameras.json   # real RTSP URLs
cp .env.example .env                   # set TOKEN
docker compose up -d --build
chromium --kiosk "http://localhost:8080/?token=<TOKEN>"
```
Tests: `cd station && npm install && npm test`.

## Adding a camera
Add an entry to `cameras.json` (unique `id`, `[a-z0-9_-]`) and restart `station`. Nothing else changes.
