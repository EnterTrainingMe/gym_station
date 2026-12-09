// What the Pi screen shows, kept HERE (not in the page) so a reloaded display, or a second phone, gets the same picture.
// Pane = {kind:'live', cameraId} | {kind:'clip', clipId, cameraId?, range?:{start,end}, measures?}   (docs/protocol.md)
const UUID = /^[0-9a-f-]{36}$/;
const MAX_PANES = 2; // shortcut: 1-2 panes (side by side), a 2x2 grid when 4 cameras/sets are wanted

export const defaultScreen = (cameraId) => ({ layout: 'single', panes: cameraId ? [{ kind: 'live', cameraId }] : [] });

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
      if (Number.isFinite(p.range?.start) && Number.isFinite(p.range?.end)) pane.range = { start: p.range.start, end: p.range.end };
      if (Array.isArray(p.measures?.series)) pane.measures = p.measures; // drawn as given; the display clamps what it reads
      panes.push(pane);
    } else return null;
  }
  return { layout: panes.length === 2 && msg.layout === 'split' ? 'split' : 'single', panes: msg.layout === 'split' ? panes : panes.slice(0, 1) };
}

/** Phone message -> the set info card, or null to clear it. restEndsAt = epoch ms: the display counts down by itself. */
export function cleanSetInfo(info) {
  if (!info || typeof info !== 'object') return null;
  const out = { exercise: str(info.exercise), set: str(info.set, 20), weight: str(info.weight, 30), reps: str(info.reps, 30), hint: str(info.hint, 300) };
  if (num(info.restEndsAt)) out.restEndsAt = info.restEndsAt;
  return out.exercise ? out : null; // nothing to show without an exercise
}

/** Starting a set switches the screen to that camera's live view, unless it already shows it (TV switching to the action). */
export function withLive(screen, cameraId) {
  if (screen.panes.some((p) => p.kind === 'live' && p.cameraId === cameraId)) return screen;
  return { layout: 'single', panes: [{ kind: 'live', cameraId }] };
}

const ACTIONS = ['play', 'pause', 'step', 'skip', 'seek']; // step = frames, skip = seconds from here, seek = clip time

/** Phone message -> a clean playback command, or null. pane null = every recording on screen (compare in step). */
export function cleanPlayback(m) {
  const pane = m.pane === 0 || m.pane === 1 ? m.pane : null;
  if (!ACTIONS.includes(m.action)) return null;
  if (m.action === 'play' || m.action === 'pause') return { pane, action: m.action };
  return num(m.value) === undefined ? null : { pane, action: m.action, value: m.value };
}

/** Display message -> where each recording is, or null. */
export function cleanPlayhead(m) {
  if (!Array.isArray(m.panes)) return null;
  return m.panes.slice(0, MAX_PANES)
    .filter((p) => (p?.pane === 0 || p?.pane === 1) && [p.t, p.start, p.end].every(Number.isFinite))
    .map((p) => ({ pane: p.pane, t: p.t, start: p.start, end: p.end, paused: p.paused === true }));
}
