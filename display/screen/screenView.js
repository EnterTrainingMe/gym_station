import { liveElement } from '../live/liveView.js';
import { clipPlayer } from '../playback/clipPlayer.js';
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
  let stop = () => {}, player = null;
  if (pane.kind === 'live') el.append(liveElement(pane.cameraId));
  else {
    player = clipPlayer(pane, ctx.token);
    const { video } = player;
    el.append(video);
    if (pane.measures) {
      const box = document.createElement('div');
      box.className = 'chart';
      box.innerHTML = '<div class="summary"></div><canvas></canvas>';
      el.append(box);
      stop = drawMeasures(box, pane.measures, video);
    }
  }
  return { key: keyOf(pane), el, stop, cameraId: pane.cameraId, kind: pane.kind, player };
}

/** ctx: {token, cameraName(id)}. */
export function renderScreen(screen, ctx) {
  root.className = screen.layout;
  const next = screen.panes.map((p) => {
    const same = shown.find((s) => s.key === keyOf(p));
    return same ?? build(p, ctx);
  });
  for (const s of shown) if (!next.includes(s)) { s.stop(); s.el.remove(); }
  // Only move what is not in place: re-inserting an iframe reloads it (the live view would reconnect at every render).
  next.forEach((n, i) => { if (root.children[i] !== n.el) root.insertBefore(n.el, root.children[i] ?? null); });
  shown = next;
}

/** Marks the live pane of cameras that are recording ("● REC"). */
export function markRecording(cameraIds) {
  for (const s of shown) s.el.classList.toggle('rec', s.kind === 'live' && cameraIds.has(s.cameraId));
}

/** The camera of the first live pane (the mouse controls highlight it). */
export const currentCamera = () => shown.find((s) => s.kind === 'live')?.cameraId ?? null;

/** A playback command for one pane, or every recording (pane null). */
export function playback(command) {
  shown.forEach((s, i) => { if (command.pane === null || command.pane === i) s.player?.command(command); });
}

/** Where each recording on screen is (nothing for live panes). */
export const playheads = () => shown.flatMap((s, i) => (s.player ? [{ pane: i, ...s.player.position() }] : []));
