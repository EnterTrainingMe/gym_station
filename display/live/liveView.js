import { delayedPlayer } from './delayedPlayer.js';

// Live video comes from go2rtc (WebRTC), embedded through its own player page.
// go2rtc listens on localhost only, so this works on the Pi itself. The stream has no audio (see station/src/live/go2rtc.mjs).
// With a delay (screen.delay, seconds) the same camera plays from the station's ring buffer instead (delayedPlayer.js).
/** {el, stop(), video?, setDelay?(s), wallMs?(t), stats?()}: all but the first two for a delayed view only. */
export function liveView(cameraId, delay = 0, token = '', opts = {}) {
  if (delay > 0) return delayedPlayer(cameraId, delay, token, opts);
  const el = document.createElement('iframe');
  el.allow = 'autoplay';
  el.src = `http://${location.hostname}:1984/stream.html?src=${encodeURIComponent(cameraId)}&mode=webrtc`;
  return { el, stop() {} };
}
