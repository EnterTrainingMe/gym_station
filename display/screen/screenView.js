import { liveElement } from '../live/liveView.js';
import { clipPlayer } from '../playback/clipPlayer.js';
import { attachOverlay } from '../overlay/clipOverlay.js';

// The screen = 1 to 4 panes (docs/protocol.md `screen`). A pane that did not change is left alone (a live player must
// not reload because the OTHER pane changed); a changed one is rebuilt.
const root = document.getElementById('screen');
let shown = []; // [{key, el, stop, cameraId}]

let delay = 0; // screen.delay: live panes play that many seconds behind
const keyOf = (p) => JSON.stringify(p) + (p.kind === 'live' ? `@${delay}` : '');

function build(pane, ctx, together) {
  const el = document.createElement('div');
  el.className = 'pane';
  const badge = document.createElement('div');
  badge.className = 'badge';
  badge.textContent = pane.kind === 'live' ? ctx.cameraName(pane.cameraId) + (delay > 0 ? ` · −${delay} s` : '') : (pane.label ?? ctx.cameraName(pane.cameraId) ?? '');
  el.append(badge);
  let player = null, overlay = null;
  if (pane.kind === 'live') el.append(liveElement(pane.cameraId, delay, ctx.token));
  else {
    player = clipPlayer(pane, ctx.token, { deferPlay: together });
    el.append(player.video);
    overlay = attachOverlay(el, pane.clipId, player, ctx.token);
  }
  return { key: keyOf(pane), el, stop: () => overlay?.stop(), cameraId: pane.cameraId, clipId: pane.clipId, kind: pane.kind, player, overlay };
}

// The small live window over the recordings; rebuilt only when its camera changes (an iframe reconnects when moved).
const pip = document.getElementById('pip');
function renderPip(cameraId, ctx) {
  const want = cameraId ? `${cameraId}@${delay}` : '';
  if (pip.dataset.camera === want) return;
  pip.dataset.camera = want;
  pip.replaceChildren(...(cameraId ? [liveElement(cameraId, delay, ctx.token)] : []));
  pip.hidden = !cameraId;
}

/** ctx: {token, cameraName(id)}. */
export function renderScreen(screen, ctx) {
  delay = screen.delay ?? 0;
  root.dataset.n = screen.panes.length;
  for (const layer of ['pose', 'speed']) document.body.classList.toggle(`no-${layer}`, !!screen.hide?.includes(layer));
  renderPip(screen.pip, ctx);
  const together = screen.panes.filter((p) => p.kind === 'clip').length >= 2;
  const fresh = new Set();
  const next = screen.panes.map((p) => {
    const same = shown.find((s) => s.key === keyOf(p));
    if (same) return same;
    const built = build(p, ctx, together);
    fresh.add(built);
    return built;
  });
  for (const s of shown) if (!next.includes(s)) { s.stop(); s.el.remove(); }
  // Only move what is not in place: re-inserting an iframe reloads it (the live view would reconnect at every render).
  next.forEach((n, i) => { if (root.children[i] !== n.el) root.insertBefore(n.el, root.children[i] ?? null); });
  shown = next;
  if (together && next.some((s) => fresh.has(s))) startTogether(next.filter((s) => s.player));
}

// Several recordings (a bench set from two cameras): all wait until every one can play, then start at the same instant.
async function startTogether(group) {
  group.forEach((s) => s.player.video.pause());
  await Promise.all(group.map((s) => s.player.ready));
  await Promise.all(group.map((s) => s.player.seekStart()));
  if (shown.some((s) => group.includes(s))) group.forEach((s) => s.player.video.play().catch(() => {}));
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

/** The phone measured a clip: draw it on the pane(s) showing it. */
export function reloadOverlay(clipId) {
  for (const s of shown) if (s.clipId === clipId) s.overlay?.reload();
}

// Recordings of one set (two cameras) must show the same moment: the first one leads, the others catch up with it
// (a timestamp comparison 5x/s, not a hope that every <video> started and decodes at the same speed).
setInterval(() => {
  const players = shown.filter((s) => s.player).map((s) => s.player);
  if (players.length < 2 || players[0].video.paused) return;
  const rel = players[0].offset();
  players.slice(1).forEach((p) => p.follow(rel));
}, 200);
