// Live video comes from go2rtc (WebRTC), embedded through its own player page.
// go2rtc listens on localhost only, so this works on the Pi kiosk itself. The stream has no audio (see station/src/live/go2rtc.mjs).
const frame = document.getElementById('live');
const clip = document.getElementById('clip');

export function showLive(cameraId) {
  clip.pause(); clip.hidden = true; frame.hidden = false;
  const src = `http://${location.hostname}:1984/stream.html?src=${encodeURIComponent(cameraId)}&mode=webrtc`;
  if (frame.dataset.src !== src) { frame.dataset.src = src; frame.src = src; }
}
