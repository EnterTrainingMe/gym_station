import { cutClip } from '../clips/clips.mjs';
import { StationError } from '../errors/errors.mjs';
import { log } from '../logging/log.mjs';
import { cleanPlayback, cleanPlayhead, cleanScreen, cleanSetInfo, defaultScreen, withLive } from '../screen/screen.mjs';

// See docs/protocol.md. Every message that concerns a camera carries cameraId. Failures carry a `code` (errors.mjs).

export function makeHandler(dataDir, manager, { onSetInfo, onManual } = {}) {
  const startedAt = new Map(); // cameraId -> epoch ms of startSet
  let chosen = null; // what the phone put on the Pi screen; null = the first camera, live
  let setInfo = null;
  let playhead = []; // where each recording on screen is, as the display last said
  const ids = () => manager.list().map((c) => c.id);
  // A camera added later, or removed while a pane shows it, must not leave the screen empty or pointing at nothing.
  const screen = () => (chosen?.panes.every((p) => p.kind === 'clip' || ids().includes(p.cameraId)) ? chosen : defaultScreen(ids()[0]));

  /** What a newly connected client must know at once (the display after a reload, a second phone). */
  const snapshot = () => [{ type: 'screen', ...screen() }, ...(setInfo ? [{ type: 'setInfo', info: setInfo }] : []), ...(playhead.length ? [{ type: 'playhead', panes: playhead }] : []), ...[...startedAt.keys()].map((cameraId) => ({ type: 'recording', cameraId, on: true }))];

  async function handle(msg, all) {
    if (msg.type === 'screen') {
      const next = cleanScreen(msg, ids());
      if (!next) return all({ type: 'error', code: 'UNKNOWN', error: 'invalid screen' });
      chosen = next;
      playhead = [];
      return all({ type: 'screen', ...screen() });
    }
    if (msg.type === 'playback') {
      const command = cleanPlayback(msg);
      return command && all({ type: 'playback', ...command });
    }
    if (msg.type === 'playhead') {
      const panes = cleanPlayhead(msg);
      if (!panes) return;
      playhead = panes;
      return all({ type: 'playhead', panes });
    }
    // A frozen live view: the screen page reloads and gets the snapshot back.
    if (msg.type === 'refresh') return all({ type: 'refresh' });
    if (msg.type === 'setInfo') {
      setInfo = cleanSetInfo(msg.info);
      onSetInfo?.(setInfo);
      return all({ type: 'setInfo', info: setInfo });
    }
    if (!manager.list().some((c) => c.id === msg.cameraId)) return all({ type: 'error', cameraId: msg.cameraId, code: 'UNKNOWN_CAMERA', error: `unknown cameraId ${msg.cameraId}` });
    if (msg.type === 'startSet') {
      // Refuse early with the real reason (wrong password, unplugged...) instead of failing 3 s after STOP.
      const st = await manager.statusOf(msg.cameraId);
      if (st.status === 'offline') {
        log('warn', 'start_refused', { cameraId: msg.cameraId, code: st.error.code });
        return all({ type: 'error', cameraId: msg.cameraId, code: st.error.code, error: st.error.message });
      }
      startedAt.set(msg.cameraId, Date.now());
      onManual?.(msg.cameraId, 'start');
      all({ type: 'recording', cameraId: msg.cameraId, on: true });
      const cur = screen(), live = withLive(cur, msg.cameraId);
      if (live !== cur) { chosen = live; all({ type: 'screen', ...screen() }); }
    } else if (msg.type === 'stopSet' && startedAt.has(msg.cameraId)) {
      const from = startedAt.get(msg.cameraId); startedAt.delete(msg.cameraId);
      onManual?.(msg.cameraId, 'stop');
      all({ type: 'recording', cameraId: msg.cameraId, on: false });
      try { all({ type: 'clipReady', cameraId: msg.cameraId, clipId: await cutClip(dataDir, msg.cameraId, from, Date.now()) }); }
      catch (e) {
        const code = e instanceof StationError ? e.code : 'UNKNOWN';
        log('error', 'clip_failed', { cameraId: msg.cameraId, code, message: e.message });
        all({ type: 'clipFailed', cameraId: msg.cameraId, code, error: String(e.message) });
      }
    }
  }
  return Object.assign(handle, { snapshot });
}
