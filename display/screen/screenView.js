import { createRewindBar } from '../live/rewindBar.js';
import { liveView } from '../live/liveView.js';
import { clipPlayer } from '../playback/clipPlayer.js';
import { attachOverlay } from '../overlay/clipOverlay.js';
import { attachDelayedOverlay } from '../overlay/delayedOverlay.js';

// The screen = 1 to 4 panes (docs/protocol.md `screen`). A pane that did not change is left alone (a live player must
// not reload because the OTHER pane changed); a changed one is rebuilt.
const root = document.getElementById('screen');
let shown = []; // [{key, el, stop, cameraId}]

let rewind = null;
let at = null; // screen.at: the live panes are paused on this wall-clock moment
let delay = 0; // screen.delay: live panes play that many seconds behind
const keyOf = (p) => JSON.stringify(p) + (p.kind === 'live' && delay > 0 ? '@delayed' : ''); // another delay = the same player, moved
const badgeOf = (pane, ctx) => (pane.kind === 'live' ? ctx.cameraName(pane.cameraId) + (at !== null ? ` · ⏸ ${new Date(at).toLocaleTimeString('fr-FR')}.${String(at % 1000).padStart(3, '0')}` : delay > 0 ? ` · −${delay} s` : '') : (pane.label ?? ctx.cameraName(pane.cameraId) ?? ''));

function build(pane, ctx, together) {
  const el = document.createElement('div');
  el.className = 'pane';
  const badge = document.createElement('div');
  badge.className = 'badge';
  const debug = document.createElement('div');
  debug.className = 'debug';
  el.append(badge, debug);
  let player = null, overlay = null, live = null;
  if (pane.kind === 'live') {
    el.append((live = liveView(pane.cameraId, delay, ctx.token, { onFreeze: ctx.onFreeze, fps: ctx.fpsOf })).el);
    if (live.wallMs) overlay = attachDelayedOverlay(el, live, pane.cameraId, ctx.token); // a delayed view draws the sets it replays
  }
  else {
    player = clipPlayer(pane, ctx.token, { deferPlay: together });
    el.append(player.video);
    overlay = attachOverlay(el, pane.clipId, player, ctx.token);
  }
  return { key: keyOf(pane), el, badge, debug, live, stop: () => { overlay?.stop(); live?.stop(); }, cameraId: pane.cameraId, clipId: pane.clipId, kind: pane.kind, player, overlay };
}

// The small live window over the recordings; rebuilt only when its camera changes (an iframe reconnects when moved).
const pip = document.getElementById('pip');
let pipView = null;
function renderPip(cameraId, ctx) {
  const want = cameraId ? `${cameraId}@${delay > 0}` : '';
  if (pip.dataset.camera === want) return void pipView?.setDelay?.(delay);
  pipView?.stop();
  pipView = cameraId ? liveView(cameraId, delay, ctx.token) : null;
  pip.dataset.camera = want;
  pip.replaceChildren(...(pipView ? [pipView.el] : []));
  pip.hidden = !cameraId;
}

/** ctx: {token, cameraName(id)}. */
export function renderScreen(screen, ctx) {
  delay = screen.delay ?? 0;
  at = screen.at ?? null;
  (rewind ??= createRewindBar(() => ctx.token)).update(delay, screen.panes.find((p) => p.kind === 'live')?.cameraId, at);
  root.dataset.n = screen.panes.length;
  for (const layer of ['pose', 'speed']) document.body.classList.toggle(`no-${layer}`, !!screen.hide?.includes(layer));
  document.body.classList.toggle('show-debug', !!screen.debug);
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
  next.forEach((n, i) => { n.live?.setDelay?.(delay); n.live?.setAt?.(at); n.badge.textContent = badgeOf(screen.panes[i], ctx); });
  if (together && next.some((s) => fresh.has(s))) startTogether(next.filter((s) => s.player));
}

// Several recordings (a bench set from two cameras): all wait until every one can play, then start at the same instant.
async function startTogether(group) {
  group.forEach((s) => s.player.video.pause());
  await Promise.all(group.flatMap((s) => [s.player.ready, s.overlay.loaded])); // loaded: which part is the set, and when it was filmed
  await Promise.all(group.map((s) => s.player.seekStart()));
  if (shown.some((s) => group.includes(s))) group.forEach((s) => s.player.video.play().catch(() => {}));
}

/** Marks the live pane of cameras that are recording ("● REC"). */
export function markRecording(cameraIds) {
  for (const s of shown) s.el.classList.toggle('rec', s.kind === 'live' && cameraIds.has(s.cameraId));
}

/** A red dot next to the name of the live cameras the session saves. */
export function markSaving(cameraIds) {
  for (const s of shown) s.el.classList.toggle('saving', s.kind === 'live' && cameraIds.includes(s.cameraId));
}

/** The camera of the first live pane (the mouse controls highlight it). */
export const currentCamera = () => shown.find((s) => s.kind === 'live')?.cameraId ?? null;

/** A playback command for one pane, or every recording (pane null). */
export function playback(command) {
  shown.forEach((s, i) => {
    if (command.pane !== null && command.pane !== i) return;
    s.player?.command(command);
    if (command.action === 'step') s.live?.step?.(command.value); // a frozen live view steps too
  });
}

/** Where each recording on screen is (nothing for live panes). */
export const playheads = () => shown.flatMap((s, i) => (s.player ? [{ pane: i, ...s.player.position() }] : []));

/** How every delayed view (real delay, buffer, restarts, last error) and recording is doing. */
export const liveStats = () => [...shown.map((s) => s.live ?? s.player), pipView].flatMap((l) => l?.stats?.() ?? []);

/** The same numbers on each pane, when the phone asked for them (screen.debug). */
export function renderDebug() {
  if (!document.body.classList.contains('show-debug')) return;
  for (const s of shown) {
    const stats = (s.live ?? s.player)?.stats?.() ?? { live: 'WebRTC, no numbers' };
    s.debug.textContent = Object.entries(stats).filter(([, v]) => v !== undefined).map(([k, v]) => `${k} ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('\n');
  }
}

/** A clip was measured (by the station or the phone): draw it on the pane(s) showing it, and on the delayed views. */
export function reloadOverlay(clipId) {
  for (const s of shown) if (s.clipId === clipId || s.kind === 'live') s.overlay?.reload();
}

// Recordings of one set (two cameras) must show the same moment: the first one leads, the others catch up with it
// (a timestamp comparison 5x/s, not a hope that every <video> started and decodes at the same speed).
setInterval(() => {
  const players = shown.filter((s) => s.player).map((s) => s.player);
  if (players.length < 2 || players[0].video.paused) return;
  players[0].free();
  const lead = players[0].place();
  players.slice(1).forEach((p) => p.follow(lead));
}, 200);
