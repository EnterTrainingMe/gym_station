import { cleanLoading } from '../event/event.mjs';

// What the Pi screen shows, kept HERE (not in the page) so a reloaded display, or a second phone, gets the same picture.
// Screen = {panes, pip?, hide?, delay?, debug?} (docs/protocol.md). Pane = {kind:'live', cameraId} | {kind:'clip', clipId, cameraId?, label?}
const UUID = /^[0-9a-f-]{36}$/;
const MAX_PANES = 4; // 1 = full screen, 2 = side by side, 3-4 = a 2x2 grid
const MAX_DELAY_S = 4 * 3600; // = SESSION_MAX_HOURS
const LAYERS = ['pose', 'speed']; // what can be hidden on recordings

export const defaultScreen = (cameraId) => ({ panes: cameraId ? [{ kind: 'live', cameraId }] : [] });

const str = (v, max = 120) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined) || undefined;
const num = (v) => (Number.isFinite(v) ? v : undefined);

/** Phone message -> a clean screen, or null when it is not valid (unknown camera, bad clip id, too many panes...). */
export function cleanScreen(msg, knownCameraIds) {
  if (!Array.isArray(msg?.panes) || msg.panes.length < 1 || msg.panes.length > MAX_PANES) return null;
  const panes = [];
  for (const p of msg.panes) {
    if (p?.kind === 'live') {
      if (!knownCameraIds.includes(p.cameraId)) return null;
      panes.push({ kind: 'live', cameraId: p.cameraId });
    } else if (p?.kind === 'clip') {
      if (typeof p.clipId !== 'string' || !UUID.test(p.clipId)) return null;
      const pane = { kind: 'clip', clipId: p.clipId };
      if (str(p.cameraId, 40)) pane.cameraId = str(p.cameraId, 40);
      if (str(p.label)) pane.label = str(p.label);
      panes.push(pane);
    } else return null;
  }
  const out = { panes };
  // The small live window only makes sense over recordings.
  if (knownCameraIds.includes(msg.pip) && panes.some((p) => p.kind === 'clip')) out.pip = msg.pip;
  const delay = Math.round(msg.delay);
  if (delay > 0) out.delay = Math.min(delay, MAX_DELAY_S); // seconds: live panes play that far behind (buffer/delayed.mjs; past the ring = the session archive)
  const at = Math.round(msg.at); // the live view is frozen on that wall-clock moment (paused, frame by frame)
  if (Number.isFinite(at) && at > Date.now() - MAX_DELAY_S * 1000 && at <= Date.now()) { out.at = at; out.delay = Math.max(out.delay ?? 0, 1); } // a frozen view is a delayed one
  const hide = Array.isArray(msg.hide) ? LAYERS.filter((l) => msg.hide.includes(l)) : [];
  if (hide.length) out.hide = hide;
  if (msg.debug === true) out.debug = true; // the players' numbers on each pane
  return out;
}

/** Who a phone belongs to: {id, name}, or undefined (an older app). */
export const cleanBy = (by) => (Number.isInteger(by?.id) && by.id > 0 ? { id: by.id, ...(str(by.name, 60) && { name: str(by.name, 60) }) } : undefined);

/** Phone message -> the set info card, or null to clear it. restEndsAt = epoch ms: the display counts down by itself. */
export function cleanSetInfo(info) {
  if (!info || typeof info !== 'object') return null;
  const out = { exercise: str(info.exercise), set: str(info.set, 20), weight: str(info.weight, 30), reps: str(info.reps, 30), hint: str(info.hint, 300) };
  for (const [k, max] of [['rpe', 10], ['next', 120], ['tempo', 30], ['format', 120], ['wearables', 80]]) if (str(info[k], max)) out[k] = str(info[k], max);
  for (const k of ['restEndsAt', 'restS', 'holdStartedAt', 'holdS']) if (num(info[k])) out[k] = info[k];
  const loading = cleanLoading(info.loading); // the plates to put on, drawn
  if (loading) out.loading = loading;
  if (['en', 'fr', 'pl'].includes(info.lang)) out.lang = info.lang; // the app's language: the countdown is spoken in it
  const by = cleanBy(info.by);
  if (by) out.by = by; // whose set it is: several people may share the platform
  return out.exercise ? out : null; // nothing to show without an exercise
}

/** Starting a set switches the screen to that camera's live view, unless it already shows it (TV switching to the action). */
export function withLive(screen, cameraId) {
  if (screen.panes.some((p) => p.kind === 'live' && p.cameraId === cameraId)) return screen;
  return { ...defaultScreen(cameraId), ...(screen.delay ? { delay: screen.delay } : {}), ...(screen.debug ? { debug: true } : {}) }; // a delayed view stays delayed
}

const isPane = (i) => Number.isInteger(i) && i >= 0 && i < MAX_PANES;
const ACTIONS = ['play', 'pause', 'step', 'skip', 'seek', 'speed']; // step = frames, skip = seconds from here, seek = clip time, speed = playback rate (1 = normal)

/** Phone message -> a clean playback command, or null. pane null = every recording on screen (compare in step). */
export function cleanPlayback(m) {
  const pane = isPane(m.pane) ? m.pane : null;
  if (!ACTIONS.includes(m.action)) return null;
  if (m.action === 'play' || m.action === 'pause') return { pane, action: m.action };
  return num(m.value) === undefined ? null : { pane, action: m.action, value: m.value };
}

/** Display message -> {error?, stats?} for the log and /diagnostics, or null: only what is known, and not much of it. */
export function cleanReport(m) {
  if (JSON.stringify(m).length > 8000) return null;
  const e = m.error, out = {};
  if (e && typeof e === 'object') out.error = { details: str(e.details, 300) ?? 'unknown', where: str(e.where, 200), cameraId: str(e.cameraId, 40), clipId: str(e.clipId, 40), status: num(e.status), fatal: e.fatal === true };
  if (Array.isArray(m.stats)) out.stats = m.stats.slice(0, MAX_PANES + 1);
  return out.error || out.stats ? out : null;
}

/** Display message -> where each recording is, or null. */
export function cleanPlayhead(m) {
  if (!Array.isArray(m.panes)) return null;
  return m.panes.slice(0, MAX_PANES)
    .filter((p) => isPane(p?.pane) && [p.t, p.start, p.end].every(Number.isFinite))
    .map((p) => ({ pane: p.pane, t: p.t, start: p.start, end: p.end, paused: p.paused === true }));
}
