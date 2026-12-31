import { readFileSync, writeFile } from 'node:fs';
import { join } from 'node:path';
import { cleanEvent, cleanLift } from '../event/event.mjs';
import { cutFrom } from '../clips/clips.mjs';
import { StationError } from '../errors/errors.mjs';
import { log } from '../logging/log.mjs';
import { cleanPlayback, cleanPlayhead, cleanReport, cleanScreen, cleanSetInfo, defaultScreen, withLive } from '../screen/screen.mjs';

// See docs/protocol.md. Every message that concerns a camera carries cameraId. Failures carry a `code` (errors.mjs).

const HOLD_BEFORE_MS = 10_000; // the pre-roll and the segment it falls in

export function makeHandler(dataDir, manager, { onSetInfo, onManual, onClip, onEvent, onPrivate, onOffAir, onSetDone, onScreen } = {}) {
  const startedAt = new Map(); // cameraId -> {at: epoch ms of startSet, release: lets the ring forget that footage}
  let chosen = null; // what the phone put on the Pi screen; null = the first camera, live
  let setInfo = null;
  let event = null; // the competition the phone runs
  let playhead = []; // where each recording on screen is, as the display last said
  let display = null; // {at, stats}: how the screen's videos were doing, as it last said
  const ids = () => manager.list().map((c) => c.id);
  // The last live camera shown is the default after a restart (instead of always the first camera).
  const lastFile = join(dataDir, 'last-camera.txt');
  let lastCamera = null;
  try { lastCamera = readFileSync(lastFile, 'utf8').trim(); } catch { /* first run */ }
  const choose = (s) => {
    lastLive = liveOf(s).length ? liveOf(s) : activeCameras(); // before the screen changes
    chosen = s;
    const live = s.panes.find((p) => p.kind === 'live')?.cameraId;
    if (live && live !== lastCamera) { lastCamera = live; writeFile(lastFile, live, () => {}); }
    onScreen?.();
  };
  const liveOf = ({ panes, pip }) => [...new Set([...panes.filter((p) => p.kind === 'live').map((p) => p.cameraId), ...(pip ? [pip] : [])])];
  let lastLive = [];
  // A camera added later, or removed while a pane shows it, must not leave the screen empty or pointing at nothing.
  const screen = () => (chosen?.panes.every((p) => p.kind === 'clip' || ids().includes(p.cameraId)) ? chosen : defaultScreen(ids().includes(lastCamera) ? lastCamera : ids()[0]));

  /** The cameras in use: live on the screen, or the last ones that were while it only plays recordings. */
  const activeCameras = () => {
    const live = liveOf(screen());
    return live.length ? live : lastLive.filter((id) => ids().includes(id));
  };

  /** What a newly connected client must know at once (the display after a reload, a second phone). */
  const snapshot = () => [{ type: 'screen', ...screen() }, ...(setInfo ? [{ type: 'setInfo', info: setInfo }] : []), ...(event ? [{ type: 'event', event }] : []), ...(playhead.length ? [{ type: 'playhead', panes: playhead }] : []), ...[...startedAt.keys()].map((cameraId) => ({ type: 'recording', cameraId, on: true }))];

  async function handle(msg, all) {
    if (msg.type === 'screen') {
      const next = cleanScreen(msg, ids());
      if (!next) return all({ type: 'error', code: 'UNKNOWN', error: 'invalid screen' });
      log('info', 'screen_set', { panes: next.panes.map((p) => (p.kind === 'live' ? p.cameraId : `clip:${p.clipId}`)), delay: next.delay ?? 0, at: next.at, pip: next.pip });
      choose(next);
      playhead = [];
      return all({ type: 'screen', ...screen() });
    }
    if (msg.type === 'playback') {
      const command = cleanPlayback(msg);
      log('info', 'playback_command', { command });
      return command && all({ type: 'playback', ...command });
    }
    if (msg.type === 'displayLog') { // what the display decided (player states, seeks, errors): the TV has no console
      const { type, event, ...data } = msg;
      if (/^[a-z_]{1,40}$/.test(event ?? '') && JSON.stringify(data).length < 3000) log('info', `display_${event}`, data);
      return;
    }
    if (msg.type === 'freeze') { // the display stepped a frame: it says which moment it now shows
      const at = Math.round(msg.at);
      if (!chosen?.at || !Number.isFinite(at) || at > Date.now() || at < Date.now() - 4 * 3600e3) return;
      log('info', 'freeze_moved', { from: chosen.at, to: at, deltaMs: at - chosen.at });
      chosen = { ...chosen, at };
      return all({ type: 'screen', ...screen() });
    }
    if (msg.type === 'playhead') {
      const panes = cleanPlayhead(msg);
      if (!panes) return;
      playhead = panes;
      return all({ type: 'playhead', panes });
    }
    if (msg.type === 'displayReport') { // for us, not for the phones
      const r = cleanReport(msg);
      if (r?.error) log(r.error.fatal ? 'error' : 'warn', 'display_error', r.error);
      if (r?.stats) display = { at: Date.now(), stats: r.stats };
      return;
    }
    // A frozen live view: the screen page reloads and gets the snapshot back.
    if (msg.type === 'refresh') return all({ type: 'refresh' });
    if (msg.type === 'setInfo') {
      setInfo = cleanSetInfo(msg.info);
      onSetInfo?.(setInfo);
      return all({ type: 'setInfo', info: setInfo });
    }
    if (msg.type === 'event') {
      event = cleanEvent(msg.event);
      onEvent?.(event);
      return all({ type: 'event', event });
    }
    // An athlete who does not want to be filmed is on the platform: nothing of it may be kept, on any camera.
    if (msg.type === 'privateLift') return onPrivate?.(msg.on === true);
    // Not on the public page: a lift filmed for the athlete only, or somebody who asked ('hand').
    if (msg.type === 'offAir') return onOffAir?.(msg.why === 'lift' ? 'lift' : 'hand', msg.on === true);
    if (!manager.list().some((c) => c.id === msg.cameraId)) return all({ type: 'error', cameraId: msg.cameraId, code: 'UNKNOWN_CAMERA', error: `unknown cameraId ${msg.cameraId}` });
    if (msg.type === 'setDone') {
      // The cameras the athlete sees on the screen, not the one the phone has selected (only used when none was ever shown).
      const live = activeCameras();
      const cameraIds = live.filter((id) => !startedAt.has(id)), cameraId = !live.length || cameraIds.includes(msg.cameraId) ? msg.cameraId : cameraIds[0];
      // Recording by hand already covers the set; during an event nothing is cut without the athlete's consent.
      if (cameraId && !startedAt.has(cameraId) && !event) onSetDone?.({ ...msg, cameraIds, cameraId });
    } else if (msg.type === 'startSet') {
      // Refuse early with the real reason (wrong password, unplugged...) instead of failing 3 s after STOP.
      const st = await manager.statusOf(msg.cameraId);
      if (st.status === 'offline') {
        log('warn', 'start_refused', { cameraId: msg.cameraId, code: st.error.code });
        return all({ type: 'error', cameraId: msg.cameraId, code: st.error.code, error: st.error.message });
      }
      startedAt.get(msg.cameraId)?.release();
      const at = Date.now();
      startedAt.set(msg.cameraId, { at, lift: cleanLift(msg.lift), release: manager.ring?.(msg.cameraId)?.hold(at - HOLD_BEFORE_MS) ?? (() => {}) });
      onManual?.(msg.cameraId, 'start');
      all({ type: 'recording', cameraId: msg.cameraId, on: true });
      const cur = screen(), live = withLive(cur, msg.cameraId);
      if (live !== cur) { choose(live); all({ type: 'screen', ...screen() }); }
    } else if (msg.type === 'cancelSet') { // called by mistake: no clip
      startedAt.get(msg.cameraId)?.release();
      if (!startedAt.delete(msg.cameraId)) return;
      onManual?.(msg.cameraId, 'stop');
      all({ type: 'recording', cameraId: msg.cameraId, on: false });
    } else if (msg.type === 'stopSet') {
      const set = startedAt.get(msg.cameraId);
      // The station restarted during the set: say so, the phone is waiting for a clip.
      if (!set) return all({ type: 'clipFailed', cameraId: msg.cameraId, code: 'NO_FOOTAGE', error: 'no recording in progress on that camera' });
      startedAt.delete(msg.cameraId);
      onManual?.(msg.cameraId, 'stop');
      all({ type: 'recording', cameraId: msg.cameraId, on: false });
      try { const clipId = await cutFrom(manager)(dataDir, msg.cameraId, set.at, Date.now(), set.lift ? { lift: set.lift } : {}); all({ type: 'clipReady', cameraId: msg.cameraId, clipId, ...(set.lift && { lift: set.lift }) }); onClip?.(clipId); }
      catch (e) {
        const code = e instanceof StationError ? e.code : 'UNKNOWN';
        log('error', 'clip_failed', { cameraId: msg.cameraId, code, message: e.message });
        all({ type: 'clipFailed', cameraId: msg.cameraId, code, error: String(e.message) });
      } finally { set.release(); }
    }
  }
  return Object.assign(handle, { snapshot, activeCameras, display: () => display });
}
