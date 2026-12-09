const API = process.env.GO2RTC_API ?? 'http://127.0.0.1:1984';

async function registerMissing(cameras) {
  const existing = await (await fetch(`${API}/api/streams`)).json();
  for (const c of cameras) {
    if (existing[c.id]) continue;
    const q = new URLSearchParams({ name: c.id, src: c.rtspUrl });
    const r = await fetch(`${API}/api/streams?${q}`, { method: 'PUT' });
    if (!r.ok) throw new Error(`go2rtc rejected ${c.id}: ${r.status}`);
    console.log('live: registered', c.id);
  }
}

// Idempotent and periodic so a go2rtc restart is healed within 10 s.
export function keepStreamsRegistered(cameras) {
  const tick = () => registerMissing(cameras).catch((e) => console.error('live:', e.message));
  tick(); setInterval(tick, 10_000);
}

// Where ffmpeg reads the single re-streamed session of a camera.
export const restreamUrl = (id) => `rtsp://127.0.0.1:8554/${id}`;
