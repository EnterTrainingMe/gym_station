// Live video comes from go2rtc (WebRTC), embedded through its own player page.
// go2rtc listens on localhost only, so this works on the Pi kiosk itself.
const frame = document.getElementById('live');
const clip = document.getElementById('clip');

// Muted by default: the camera hears the screen's own speakers, which echoes. The controls bar can switch it on.
let sound = false, lastCamera = null;
export const soundOn = () => sound;
export function toggleSound() {
  sound = !sound; clip.muted = !sound;
  if (!frame.hidden && lastCamera) showLive(lastCamera); // reload the player with/without the audio track
}

export function showLive(cameraId) {
  lastCamera = cameraId;
  clip.pause(); clip.hidden = true; frame.hidden = false;
  const src = `http://${location.hostname}:1984/stream.html?src=${encodeURIComponent(cameraId)}&mode=webrtc${sound ? '' : '&media=video'}`;
  if (frame.dataset.src !== src) { frame.dataset.src = src; frame.src = src; }
}
