// A camera that is not recording says WHY on the screen (same codes as the station's errors.mjs).
const el = document.getElementById('health');

const HINTS = {
  CAMERA_UNREACHABLE: 'Camera not reachable. Is it powered and on the same network?',
  CAMERA_AUTH_FAILED: 'Camera refused the login. Check the camera account in the Tapo app.',
  CAMERA_STREAM_NOT_FOUND: 'Camera has no such video stream.',
  CAMERA_TIMEOUT: 'Camera is not answering (Wi-Fi too weak?).',
  STREAM_NOT_BUFFERING: 'Camera answers but the station is not recording it. Restart the station.',
  FFMPEG_MISSING: 'ffmpeg is missing on the station.',
};

export function renderHealth(camera) {
  if (!camera || camera.status === 'online') { el.hidden = true; return; }
  el.hidden = false;
  el.textContent = camera.status === 'connecting' ? 'Connecting to the camera…' : (HINTS[camera.error?.code] ?? 'Camera offline.');
}
