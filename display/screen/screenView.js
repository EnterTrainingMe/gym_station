import { liveElement } from '../live/liveView.js';
import { clipElement } from '../playback/clipPlayer.js';
import { drawMeasures } from '../measures/measuresPanel.js';

// The screen = 1 or 2 panes (docs/protocol.md `screen`). A pane that did not change is left alone (a live player must
// not reload because the OTHER pane changed); a changed one is rebuilt.
const root = document.getElementById('screen');
let shown = []; // [{key, el, stop, cameraId}]

const keyOf = (p) => JSON.stringify(p);

function build(pane, ctx) {
  const el = document.createElement('div');
  el.className = 'pane';
  const badge = document.createElement('div');
  badge.className = 'badge';
  badge.textContent = pane.kind === 'live' ? ctx.cameraName(pane.cameraId) : (pane.label ?? ctx.cameraName(pane.cameraId) ?? '');
  el.append(badge);
  let stop = () => {};
  if (pane.kind === 'live') el.append(liveElement(pane.cameraId));
  else {
    const video = clipElement(pane, ctx.token);
    el.append(video);
    if (pane.measures) {
      const box = document.createElement('div');
      box.className = 'chart';
      box.innerHTML = '<div class="summary"></div><canvas></canvas>';
      el.append(box);
      stop = drawMeasures(box, pane.measures, video);
    }
  }
  return { key: keyOf(pane), el, stop, cameraId: pane.cameraId, kind: pane.kind };
}

/** ctx: {token, cameraName(id)}. */
export function renderScreen(screen, ctx) {
  root.className = screen.layout;
  const next = screen.panes.map((p) => {
    const same = shown.find((s) => s.key === keyOf(p));
    return same ?? build(p, ctx);
  });
  for (const s of shown) if (!next.includes(s)) { s.stop(); s.el.remove(); }
  root.replaceChildren(...next.map((n) => n.el));
  shown = next;
}

/** Marks the live pane of cameras that are recording ("● REC"). */
export function markRecording(cameraIds) {
  for (const s of shown) s.el.classList.toggle('rec', s.kind === 'live' && cameraIds.has(s.cameraId));
}

/** The camera of the first live pane (the mouse controls highlight it). */
export const currentCamera = () => shown.find((s) => s.kind === 'live')?.cameraId ?? null;
