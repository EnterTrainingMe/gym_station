import { rtspUrlOf } from '../cameras/cameras.mjs';
import { log } from '../logging/log.mjs';

const API = process.env.GO2RTC_API ?? 'http://127.0.0.1:1984';

// Video only by default: the camera hears the screen's own speakers (echo), and nothing here needs sound.
// GYM_AUDIO=1 keeps the camera's audio (live + clips).
const media = process.env.GYM_AUDIO === '1' ? '' : '#media=video';

export async function registerStream(c) {
  const q = new URLSearchParams({ name: c.id, src: rtspUrlOf(c) + media });
  const r = await fetch(`${API}/api/streams?${q}`, { method: 'PUT' });
  if (!r.ok) throw new Error(`go2rtc rejected ${c.id}: ${r.status}`);
}

export async function removeStream(id) {
  await fetch(`${API}/api/streams?${new URLSearchParams({ src: id })}`, { method: 'DELETE' }).catch(() => {});
}

async function registerMissing(cameras) {
  const existing = await (await fetch(`${API}/api/streams`)).json();
  for (const c of cameras) {
    if (existing[c.id]) continue;
    await registerStream(c);
    log('info', 'live_registered', { cameraId: c.id });
  }
}

let warned = false;
/** Idempotent and periodic so a go2rtc restart is healed within 10 s. [getCameras] is read each tick (cameras change at runtime). */
export function keepStreamsRegistered(getCameras) {
  const tick = () => registerMissing(getCameras()).then(() => (warned = false)).catch((e) => {
    if (!warned) log('error', 'go2rtc_unreachable', { message: e.message }); // once per outage, not every 10 s
    warned = true;
  });
  tick(); setInterval(tick, 10_000);
}

// Where ffmpeg reads the single re-streamed session of a camera.
export const restreamUrl = (id) => `rtsp://127.0.0.1:8554/${id}`;
