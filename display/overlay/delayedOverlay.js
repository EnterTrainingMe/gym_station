// The delayed view shows the measures of the sets it is replaying: each one at the moment it was filmed, on the station's clock.
import { overlayView } from './overlayView.js';
import { fetchOverlay } from './clipOverlay.js';
import { setAt } from './setAt.js';

const RING_S = 200; // older than this cannot be on a delayed view (the ring buffer keeps 180 s)

export function attachDelayedOverlay(el, live, cameraId, token) {
  let sets = [], shown = null, stopped = false;
  const view = overlayView(el, live.video, (media) => { const wall = live.wallMs(media); return shown && wall !== null ? (wall - shown.videoStartMs) / 1000 : null; });
  const pick = setInterval(() => {
    const now = setAt(sets, live.wallMs());
    if (now !== shown) { shown = now; view.show(now); }
  }, 250);

  async function reload() {
    const clips = await fetch(`/clips?token=${encodeURIComponent(token)}`).then((r) => r.json()).catch(() => null);
    if (!Array.isArray(clips) || stopped) return;
    const recent = clips.filter((c) => c.cameraId === cameraId && c.videoStartMs + c.durationS * 1000 > Date.now() - RING_S * 1000);
    const loaded = await Promise.all(recent.map(async (c) => ({ ...(await fetchOverlay(c.clipId, token)), durationS: c.durationS })));
    if (!stopped) sets = loaded.filter((o) => o.videoStartMs && (o.measures || o.pose?.length));
  }
  reload();
  return { reload, stop() { stopped = true; clearInterval(pick); view.stop(); } };
}
