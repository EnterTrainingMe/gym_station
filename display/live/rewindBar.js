// The timeline of a TV when you search a moment in a film: for 3 s after the phone moves the live view back, it shows the
// frame at that moment, where it sits in today's session footage and where the activity was (bars = motion, white = peak).
const SHOW_MS = 3000, LIVE_SHOW_MS = 1500, RING_S = 180, TTL_MS = 10_000, THUMB_WAIT_MS = 150;

const clock = (ms) => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const behind = (s) => { // 75 -> "−1:15", 3725 -> "−1:02:05"
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(Math.floor(s % 60)).padStart(2, '0');
  return `−${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${r}`;
};

export function createRewindBar(token) {
  const el = document.createElement('div');
  el.id = 'rewind';
  el.hidden = true;
  el.innerHTML = '<div class="rw-card"><img class="rw-thumb" alt="" hidden><div class="rw-label"><span class="rw-behind"></span><span class="rw-at"></span></div></div>'
    + '<canvas class="rw-bars" width="1600" height="90"></canvas><div class="rw-ends"><span class="rw-from"></span><span class="rw-to">LIVE</span></div>';
  document.body.append(el);
  const q = (c) => el.querySelector(c), thumb = q('.rw-thumb'), card = q('.rw-card'), bars = q('.rw-bars');
  let delay = 0, last = null, hideTimer = 0, thumbTimer = 0, cache = { at: 0, camera: null, data: null };
  thumb.onload = () => { thumb.hidden = false; };
  thumb.onerror = () => { thumb.hidden = true; };

  async function activity(camera) { // the archive's span and motion, cached
    if (cache.camera === camera && Date.now() - cache.at < TTL_MS) return cache.data;
    let data = null;
    try { const r = await fetch(`/archive/activity?camera=${encodeURIComponent(camera)}&token=${encodeURIComponent(token())}`); data = r.ok ? await r.json() : null; } catch { /* ring only */ }
    cache = { at: Date.now(), camera, data };
    return data;
  }

  function draw(data, pos) {
    const c = bars.getContext('2d'), w = bars.width, h = bars.height;
    c.clearRect(0, 0, w, h);
    c.fillStyle = 'rgba(255,255,255,.18)'; c.fillRect(0, h - 4, w, 4);
    if (data) {
      const n = data.levels.length, bw = w / n, peaks = new Set(data.peaks.map((t) => Math.floor((t - data.fromMs) / data.bucketMs)));
      data.levels.forEach((v, i) => {
        if (!v) return;
        c.fillStyle = peaks.has(i) ? '#fff' : 'rgba(229,57,53,.85)';
        c.fillRect(i * bw, h - 6 - (h - 14) * v / 100, Math.max(1, bw - 1), (h - 14) * v / 100);
      });
    }
    c.fillStyle = '#fff'; c.fillRect(pos * w - 3, 0, 6, h);
  }

  return {
    async update(newDelay, camera, at = null) {
      const changed = (at ?? newDelay) !== last; // a frozen view is told apart by its moment, not by its (ever growing) delay
      last = at ?? newDelay;
      delay = at === null ? newDelay : (Date.now() - at) / 1000;
      if (!changed) return;
      clearTimeout(hideTimer); clearTimeout(thumbTimer);
      const data = camera && delay ? await activity(camera) : null;
      const now = Date.now(), viewMs = at ?? now - delay * 1000, startMs = data?.fromMs ?? now - Math.max(delay, RING_S) * 1000;
      const pos = Math.max(0, Math.min(1, (viewMs - startMs) / (now - startMs)));
      q('.rw-behind').textContent = delay ? `${at === null ? '' : '⏸ '}${behind(Math.round(delay))}` : 'LIVE';
      q('.rw-at').textContent = at === null ? clock(viewMs) : `${clock(viewMs)}.${String(viewMs % 1000).padStart(3, '0')}`; // milliseconds: that is what frame stepping is for
      q('.rw-from').textContent = clock(startMs);
      q('.rw-to').textContent = delay ? 'LIVE' : '';
      draw(data, pos);
      card.style.left = `${Math.max(12, Math.min(88, pos * 100))}%`;
      thumb.hidden = true;
      if (data && delay) { // wait a moment: several quick changes must not each make the station cut a frame
        const url = `/archive/${encodeURIComponent(camera)}/thumb/${viewMs}.jpg?token=${encodeURIComponent(token())}`;
        thumbTimer = setTimeout(() => { thumb.src = url; }, THUMB_WAIT_MS);
      }
      el.hidden = false;
      hideTimer = setTimeout(() => { el.hidden = true; }, delay ? SHOW_MS : LIVE_SHOW_MS);
    },
  };
}
