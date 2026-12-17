// Draws what was measured on a set over a video: the skeleton on the picture, the speed curve under it.
// It works when the video shows a new frame, and only then: a paused screen costs nothing.
import { drawCurve } from '../measures/measuresPanel.js';

// Joint order: shoulders, elbows, wrists, hips, knees, ankles (left then right).
const BONES = [[0, 1], [0, 2], [2, 4], [1, 3], [3, 5], [0, 6], [1, 7], [6, 7], [6, 8], [8, 10], [7, 9], [9, 11]];

/** The frame nearest to t (frames are in time order), or null when none is within 0.3 s. */
export function frameAt(frames, t) {
  let lo = 0, hi = frames.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (frames[mid][0] < t) lo = mid + 1; else hi = mid; }
  const best = [frames[lo - 1], frames[lo]].filter(Boolean).sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0];
  return best && Math.abs(best[0] - t) <= 0.3 ? best : null;
}

/** [timeOf](media time of the frame on screen) = seconds into the measured set's clip, or null: nothing to draw now. */
export function overlayView(el, video, timeOf = (t) => t) {
  const canvas = document.createElement('canvas');
  canvas.className = 'pose';
  const box = document.createElement('div');
  box.className = 'chart';
  box.innerHTML = '<div class="summary"></div><div class="curve"><canvas></canvas><div class="head"></div></div>';
  box.hidden = true;
  el.append(canvas, box);
  let frames = [], curve = null, media = 0, handle = 0, drawn = false;

  function draw() {
    const t = timeOf(media);
    curve?.moveTo(t);
    const f = t !== null && frames.length && video.videoWidth ? frameAt(frames, t) : null;
    if (!f && !drawn) return;
    const w = canvas.clientWidth, h = canvas.clientHeight, g = canvas.getContext('2d');
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; } else g.clearRect(0, 0, w, h);
    drawn = !!f;
    if (!f) return;
    // The video is letterboxed in the pane (object-fit: contain): draw inside the picture, not the pane.
    const k = Math.min(w / video.videoWidth, h / video.videoHeight);
    const vw = video.videoWidth * k, vh = video.videoHeight * k, x0 = (w - vw) / 2, y0 = (h - vh) / 2;
    const at = (j) => (f[1 + j * 2] == null ? null : [x0 + f[1 + j * 2] * vw, y0 + f[2 + j * 2] * vh]);
    g.lineWidth = 3; g.lineCap = 'round'; g.strokeStyle = '#00e676';
    g.beginPath();
    for (const [a, b] of BONES) { const p = at(a), q = at(b); if (p && q) { g.moveTo(...p); g.lineTo(...q); } }
    g.stroke();
    g.fillStyle = '#ffeb3b';
    for (let j = 0; j < 12; j++) { const p = at(j); if (p) { g.beginPath(); g.arc(...p, 4, 0, 7); g.fill(); } }
  }
  const onFrame = (_, m) => { media = m.mediaTime; draw(); handle = video.requestVideoFrameCallback(onFrame); };
  handle = video.requestVideoFrameCallback(onFrame);
  const resized = new ResizeObserver(() => { curve?.redraw(); draw(); });
  resized.observe(el);

  return {
    /** {pose?, measures?} of a set (docs/protocol.md), or null to clear. */
    show(o) {
      frames = Array.isArray(o?.pose) ? o.pose : [];
      box.hidden = !(o?.measures?.series?.length > 1);
      curve = box.hidden ? null : drawCurve(box, o.measures);
      draw();
    },
    stop() { video.cancelVideoFrameCallback(handle); resized.disconnect(); },
  };
}
