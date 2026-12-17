// What the phone measured on a recording: the skeleton over the video, the speed curve under it, and the part of the
// clip that is the set. overlay = {range?, measures?, pose?: [[t, x1,y1 .. x12,y12]]} (docs/protocol.md).
import { drawMeasures } from '../measures/measuresPanel.js';

// Joint order: shoulders, elbows, wrists, hips, knees, ankles (left then right).
const BONES = [[0, 1], [0, 2], [2, 4], [1, 3], [3, 5], [0, 6], [1, 7], [6, 7], [6, 8], [8, 10], [7, 9], [9, 11]];

/** The frame nearest to t (frames are in time order), or null when none is within 0.3 s. */
export function frameAt(frames, t) {
  let lo = 0, hi = frames.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (frames[mid][0] < t) lo = mid + 1; else hi = mid; }
  const best = [frames[lo - 1], frames[lo]].filter(Boolean).sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0];
  return best && Math.abs(best[0] - t) <= 0.3 ? best : null;
}

export function attachOverlay(el, clipId, player, token) {
  const canvas = document.createElement('canvas');
  canvas.className = 'pose';
  const box = document.createElement('div');
  box.className = 'chart';
  box.innerHTML = '<div class="summary"></div><canvas></canvas>';
  box.hidden = true;
  el.append(canvas, box);
  const { video } = player;
  let frames = [], stopChart = () => {}, raf = 0, stopped = false;

  const draw = () => {
    raf = requestAnimationFrame(draw);
    const w = (canvas.width = canvas.clientWidth), h = (canvas.height = canvas.clientHeight);
    const f = frames.length && video.videoWidth ? frameAt(frames, video.currentTime) : null;
    if (!f) return;
    // The video is letterboxed in the pane (object-fit: contain): draw inside the picture, not the pane.
    const k = Math.min(w / video.videoWidth, h / video.videoHeight);
    const vw = video.videoWidth * k, vh = video.videoHeight * k, x0 = (w - vw) / 2, y0 = (h - vh) / 2;
    const at = (j) => (f[1 + j * 2] == null ? null : [x0 + f[1 + j * 2] * vw, y0 + f[2 + j * 2] * vh]);
    const g = canvas.getContext('2d');
    g.lineWidth = 3; g.lineCap = 'round'; g.strokeStyle = '#00e676';
    for (const [a, b] of BONES) {
      const p = at(a), q = at(b);
      if (p && q) { g.beginPath(); g.moveTo(...p); g.lineTo(...q); g.stroke(); }
    }
    g.fillStyle = '#ffeb3b';
    for (let j = 0; j < 12; j++) { const p = at(j); if (p) { g.beginPath(); g.arc(...p, 4, 0, 7); g.fill(); } }
  };
  draw();

  async function reload() {
    const res = await fetch(`/clips/${encodeURIComponent(clipId)}/overlay?token=${encodeURIComponent(token)}`).catch(() => null);
    if (!res?.ok || stopped) return; // not measured (yet)
    const o = await res.json();
    frames = Array.isArray(o.pose) ? o.pose : [];
    stopChart();
    box.hidden = !o.measures?.series?.length;
    stopChart = box.hidden ? () => {} : drawMeasures(box, o.measures, video);
    player.setSource(o);
    player.setRange(o.range);
  }
  const loaded = reload();

  return { reload, loaded, stop: () => { stopped = true; cancelAnimationFrame(raf); stopChart(); } };
}
