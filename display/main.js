import { connect } from './realtime/connection.js';
import { showLive } from './live/liveView.js';
import { renderHealth } from './live/cameraHealth.js';
import { playClip } from './playback/clipPlayer.js';
import { showMeasures, hideMeasures } from './measures/measuresPanel.js';
import { renderSetup } from './onboarding/setupPanel.js';

const badge = document.getElementById('badge');
let token = '', pair = null, cameras = [], current = null, phones = 0;

function render() {
  renderSetup({ pair, phones, cameraCount: cameras.length });
  renderHealth(cameras.find((c) => c.id === current));
}
function live(cameraId) { current = cameraId; hideMeasures(); if (cameraId) showLive(cameraId); setBadge(); render(); }
function setBadge(rec = false) {
  const name = cameras.find((c) => c.id === current)?.name ?? current ?? '';
  badge.textContent = (rec ? '● REC ' : '') + name; badge.className = rec ? 'rec' : '';
}

async function loadCameras() {
  try {
    cameras = await (await fetch(`/cameras?token=${encodeURIComponent(token)}`)).json();
    if (!cameras.some((c) => c.id === current)) live(cameras[0]?.id ?? null); else render();
  } catch { /* station restarting: next poll */ }
}

// The Pi's own screen is trusted: it gets the token (and the pairing QR) from the loopback-only /pair/info.
pair = await (await fetch('/pair/info')).json();
token = pair.token;
await loadCameras();
setInterval(loadCameras, 10_000); // keeps camera health fresh

connect(token, (m) => {
  if (m.type === 'status') { phones = m.phones; render(); }
  else if (m.type === 'camerasChanged') loadCameras();
  else if (m.type === 'recording') { if (m.on) live(m.cameraId); setBadge(m.on); }
  else if (m.type === 'live') live(m.cameraId);
  else if (m.type === 'playClip') { current = m.cameraId; hideMeasures(); playClip(m.clipId, token); setBadge(); }
  else if (m.type === 'showMeasures') { current = m.cameraId; showMeasures(m.measures, playClip(m.clipId, token, m.range)); setBadge(); }
}, undefined, 'display');
