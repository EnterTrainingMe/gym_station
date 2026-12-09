import { cutClip } from '../clips/clips.mjs';
import { StationError } from '../errors/errors.mjs';
import { log } from '../logging/log.mjs';

// See docs/protocol.md. Every message that concerns a camera carries cameraId. Failures carry a `code` (errors.mjs).
const RELAYED = ['showMeasures', 'playClip', 'live']; // phone -> display, forwarded untouched

export function makeHandler(dataDir, manager) {
  const startedAt = new Map(); // cameraId -> epoch ms of startSet

  return async function handle(msg, all, others) {
    if (!manager.list().some((c) => c.id === msg.cameraId)) return all({ type: 'error', cameraId: msg.cameraId, code: 'UNKNOWN_CAMERA', error: `unknown cameraId ${msg.cameraId}` });
    if (msg.type === 'startSet') {
      // Refuse early with the real reason (wrong password, unplugged...) instead of failing 3 s after STOP.
      const st = await manager.statusOf(msg.cameraId);
      if (st.status === 'offline') {
        log('warn', 'start_refused', { cameraId: msg.cameraId, code: st.error.code });
        return all({ type: 'error', cameraId: msg.cameraId, code: st.error.code, error: st.error.message });
      }
      startedAt.set(msg.cameraId, Date.now());
      all({ type: 'recording', cameraId: msg.cameraId, on: true });
    } else if (msg.type === 'stopSet' && startedAt.has(msg.cameraId)) {
      const from = startedAt.get(msg.cameraId); startedAt.delete(msg.cameraId);
      all({ type: 'recording', cameraId: msg.cameraId, on: false });
      try { all({ type: 'clipReady', cameraId: msg.cameraId, clipId: await cutClip(dataDir, msg.cameraId, from, Date.now()) }); }
      catch (e) {
        const code = e instanceof StationError ? e.code : 'UNKNOWN';
        log('error', 'clip_failed', { cameraId: msg.cameraId, code, message: e.message });
        all({ type: 'clipFailed', cameraId: msg.cameraId, code, error: String(e.message) });
      }
    } else if (RELAYED.includes(msg.type)) others(msg);
  };
}
