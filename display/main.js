import { connect } from './realtime/connection.js';
import { showLive } from './live/liveView.js';
import { playClip } from './playback/clipPlayer.js';
import { showMeasures, hideMeasures } from './measures/measuresPanel.js';

const token = new URLSearchParams(location.search).get('token') ?? '';
const badge = document.getElementById('badge');
let cameras = [], current = null;

function live(cameraId) { current = cameraId; hideMeasures(); showLive(cameraId); setBadge(); }
function setBadge(rec = false) {
  const name = cameras.find((c) => c.id === current)?.name ?? current ?? '';
  badge.textContent = (rec ? '● REC ' : '') + name; badge.className = rec ? 'rec' : '';
}

fetch(`/cameras?token=${encodeURIComponent(token)}`).then((r) => r.json()).then((list) => { cameras = list; live(list[0]?.id); });

connect(token, (m) => {
  if (m.type === 'recording') { if (m.on) live(m.cameraId); setBadge(m.on); }
  else if (m.type === 'live') live(m.cameraId);
  else if (m.type === 'playClip') { current = m.cameraId; hideMeasures(); playClip(m.clipId, token); setBadge(); }
  else if (m.type === 'showMeasures') { current = m.cameraId; showMeasures(m.measures, playClip(m.clipId, token, m.range)); setBadge(); }
});
