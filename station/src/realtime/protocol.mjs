import { cutClip } from '../clips/clips.mjs';

// See docs/protocol.md. Every message that concerns a camera carries cameraId.
const RELAYED = ['showMeasures', 'playClip', 'live']; // phone -> display, forwarded untouched

export function makeHandler(dataDir, cameras) {
  const known = new Set(cameras.map((c) => c.id));
  const startedAt = new Map(); // cameraId -> epoch ms of startSet

  return async function handle(msg, all, others) {
    if (!known.has(msg.cameraId)) return all({ type: 'error', error: `unknown cameraId ${msg.cameraId}` });
    if (msg.type === 'startSet') {
      startedAt.set(msg.cameraId, Date.now());
      all({ type: 'recording', cameraId: msg.cameraId, on: true });
    } else if (msg.type === 'stopSet' && startedAt.has(msg.cameraId)) {
      const from = startedAt.get(msg.cameraId); startedAt.delete(msg.cameraId);
      all({ type: 'recording', cameraId: msg.cameraId, on: false });
      try { all({ type: 'clipReady', cameraId: msg.cameraId, clipId: await cutClip(dataDir, msg.cameraId, from, Date.now()) }); }
      catch (e) { all({ type: 'clipFailed', cameraId: msg.cameraId, error: String(e.message) }); }
    } else if (RELAYED.includes(msg.type)) others(msg);
  };
}
