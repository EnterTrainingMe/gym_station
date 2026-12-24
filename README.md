# Gym Station

Tapo camera(s) → Raspberry Pi → screen, remote-controlled from the ETM phone app.

## Set up (10 minutes, nothing to edit by hand)

**Before, in the Tapo app** (once per camera): Camera → Settings → Advanced Settings → **Camera Account** → create a
username + password (this is *not* your Tapo login). Give the camera a fixed IP in your router if you can.

1. **Pi:** `git clone` this repo, `docker compose up -d --build`.
2. **Screen:** open the station page in a maximized app window (not `--kiosk`: kiosk hides the desktop bar and, with no
   keyboard, you cannot get out): `chromium --app=http://localhost:8090/ --start-maximized`. It shows a **QR code**.
   Move the mouse: **Fullscreen / Exit fullscreen**, camera buttons, **Live** and **Pair phone** (the QR again) appear
   and hide after a few seconds. Everything on the screen works with the mouse alone.
3. **Phone** (ETM app → workout → set camera screen → camera icon, admin for now): **Scan QR code**. Paired.
4. **Add a camera:** tap **Add a camera**, the app lists the cameras found on your network, pick one, type the camera
   account, **Test and add**. A wrong password, an unplugged camera or a wrong network are told apart in plain words.

Add more cameras the same way (front, side, other room). Nothing needs a restart.

## When something is wrong
- The **screen** shows why a camera is not recording (login refused, unreachable, ...).
- The **phone** shows the same in its own language, and sends every station error to the ETM admin debug console
  (kind `manual`, type `GymStation`) so it can be found later with the user and the time.
- The **Pi** keeps its own log: `data/logs/station.jsonl` (JSON lines, credentials redacted, rotated at 2 MB).
  `GET /diagnostics?token=…` returns camera status + the last 80 lines. Quick look: `docker compose logs -f station`.

| Folder | Feature |
|---|---|
| `station/src/config` | token (generated on first start) |
| `station/src/cameras` | camera store (data/cameras.json), runtime manager (add/remove, status), routes |
| `station/src/setup` | LAN scan for RTSP devices, camera probe (tells login / network / path errors apart) |
| `station/src/pairing` | QR payload + SVG, loopback-only `/pair/info` |
| `station/src/live` | go2rtc: one RTSP session per Tapo, WebRTC + re-stream |
| `station/src/broadcast` | the public live page: segments + state sent to the video storage ([protocol](docs/protocol.md#going-live)) |
| `station/src/buffer` | per-camera ffmpeg ring buffer (3 min) + the index that dates every segment, delayed view |
| `station/src/session` | the session: motion per second -> only the sets are kept as clips, keypoints of everything ([protocol](docs/protocol.md#session-watching-without-being-asked)) |
| `station/src/clips` | cut a clip from the buffer, clip download, cleanup |
| `station/src/realtime` | WebSocket hub (phone/display roles) + message handling ([protocol](docs/protocol.md)) |
| `station/src/errors` `logging` `diagnostics` | error codes + redaction, jsonl log, `/ping` `/diagnostics` |
| `station/src/http` | server, auth, JSON helpers, static display |
| `display/live` `playback` `measures` `onboarding` `realtime` | the screen page, one folder per feature |

## Updates
**Rule: everything goes straight to `master`, no pull requests, and every update is a version tag.** Tag the tested commit with the
next `vX.Y.Z` (minor = new feature, patch = fix). The tag builds the image and a GitHub Release:
https://github.com/EnterTrainingMe/gym_station/releases.

Release: `git tag v1.2.0 && git push origin v1.2.0` (GitHub builds the arm64 image and publishes it on ghcr.io; the package
must be **public**). Stations look for a new release every 6 h and at start; the screen then shows **Update to v1.2.0**
(move the mouse), and so does the ETM app's station remote. The station only writes `data/update-request`; `update/update.sh`, run by systemd on the Pi, pulls it,
restarts and goes back to the previous version if it does not answer. Refused while a set is being recorded.

Once per Pi: `sudo ./update/install.sh`.

### Going back after a bad release
Every release stays in ghcr.io (tags are never deleted) and the Pi keeps the release before the current one on its disk (older ones are removed at each update, about 1 GB each, and downloaded again when asked for). Three ways, all through the same updater (health check + automatic return if the old one does not answer either):
- **Phone:** remote panel -> "Other versions" -> "Switch to vX.Y.Z" (the station lists its 10 newest releases).
- **Pi shell, even when the station is broken:** `sudo ./update/rollback.sh` (the release before the last update, recorded in `data/previous-version`) or `sudo ./update/rollback.sh v1.2.0`.
- A release that does not even start is already undone by the updater itself.
To stop everyone from getting a bad release, fix forward with a new tag: stations only offer the highest version.

### Dev workflow (testing a change on the Pi before releasing)
The Pi normally runs the release image (`:current`). To try local code, from this folder:
```
rsync -rci --exclude .git --exclude data --exclude .env --exclude node_modules --exclude .DS_Store --exclude go2rtc.yaml ./ jpec@raspberrypi.local:gym_station/
ssh jpec@raspberrypi.local 'cd ~/gym_station && docker compose up -d --build station'   # check localhost:8090/ping
```
- `--build` replaces `:current` with a local image whose version is **`dev`**; the screen then shows an amber **DEV build** badge
  (bottom left) and `/ping` reports `dev`. Never exclude `go2rtc.yaml` from the rsync: the Pi's copy holds the camera passwords.
- A `dev` station offers the latest release as an update (any release is newer than `dev`): pressing it goes back to the release image.
  Releasing (tag, above) and updating from the screen is how you leave dev mode; do not `--build` again unless you mean to test code.
- Only the station is rebuilt; changes to `docker-compose.yml`/`update/` need a rsync and, for `update/`, `sudo ./update/install.sh` again.
 Changes to `docker-compose.yml` or `update/` are **not** carried by an update.

### Speaker (Bluetooth) and voice
Operated from the phone only (`/speaker/*`, [protocol](docs/protocol.md)). The container borrows the host's `bluetoothd` and PipeWire
(compose mounts `/run/dbus` and `/run/user/1000`, uid 1000 = the Pi user) and bundles piper voices (en, fr). **Not carried by an
update**: after the first release with it, rsync `docker-compose.yml` to the Pi and `docker compose up -d` there once.

Tests: `cd station && npm install && npm test` (with ffmpeg installed they also run a real buffer and clip). Without a camera: `DATA=/tmp/gs RESTREAM=/folder node src/index.mjs`
plays `/folder/<camera id>` (a video file) as that camera. Rep counting data and evaluation: [ml/README.md](ml/README.md).

## Security
The token (data/token) is the only secret on the LAN. It is shown only as a QR on the Pi's own screen (`/pair/info`
answers loopback only). Camera passwords live in `data/cameras.json` (mode 600) and never leave the Pi: not in any API
response, log or error. Camera/scan endpoints only accept LAN addresses.

Where this is going: [docs/vision.md](docs/vision.md) (a TV for your training: recordings on demand, split screen, set info + coach hint, live feedback later).
