// Live video comes from go2rtc (WebRTC), embedded through its own player page.
// go2rtc listens on localhost only, so this works on the Pi itself. The stream has no audio (see station/src/live/go2rtc.mjs).
export function liveElement(cameraId) {
  const frame = document.createElement('iframe');
  frame.allow = 'autoplay';
  frame.src = `http://${location.hostname}:1984/stream.html?src=${encodeURIComponent(cameraId)}&mode=webrtc`;
  return frame;
}
