import { setLogSink } from './log.js';
import { connect } from './realtime/connection.js';
import { renderHealth } from './live/cameraHealth.js';
import { renderScreen, markRecording, markSaving, currentCamera, playback, playheads, reloadOverlay, liveStats, renderDebug } from './screen/screenView.js';
import { renderSetInfo } from './setinfo/setInfoPanel.js';
import { renderEvent } from './event/eventView.js';
import { sessionText } from './live/sessionText.js';
import { renderLive } from './live/liveCount.js';
import { renderSetup } from './onboarding/setupPanel.js';
import { initControls } from './controls/controlBar.js';
import { createUpdateControl } from './controls/updateControl.js';

window.liveStats = liveStats; // for the browser console

let token = '', pair = null, cameras = [], phones = 0, showPair = false, dismissed = false, setupVisible = false;
let screen = null, link = null, boot = null, session = { on: false };
const recording = new Set();

const cameraName = (id) => cameras.find((c) => c.id === id)?.name ?? id ?? '';
const send = (o) => link?.send(o);

let updates = null;

const controls = initControls({
  getUpdate: () => updates?.button(),
  getCameras: () => cameras,
  getCurrent: currentCamera,
  getPairOpen: () => setupVisible,
  onCamera: (id) => send({ type: 'screen', panes: [{ kind: 'live', cameraId: id }] }),
  onLive: () => send({ type: 'screen', panes: [{ kind: 'live', cameraId: currentCamera() ?? cameras[0]?.id }] }),
  onPair: () => { dismissed = setupVisible; showPair = !setupVisible; render(); }, // Close also works on the automatic pairing screen
});

const pairChip = document.getElementById('pairchip');
pairChip.onclick = () => { dismissed = false; showPair = true; render(); }; // always there: the QR + address in a dialog

function render() {
  setupVisible = renderSetup({ pair, phones, cameraCount: cameras.length, force: showPair, dismissed, onClose: () => { dismissed = true; showPair = false; render(); } });
  if (screen) { renderScreen(screen, { token, cameraName, fpsOf: (id) => cameras.find((c) => c.id === id)?.video?.fps, onFreeze: (ms) => send({ type: 'freeze', at: ms }) }); markRecording(recording); }
  pairChip.hidden = setupVisible;
  controls?.refresh();
  showSession();
  renderHealth(cameras.find((c) => c.id === currentCamera()));
}

async function loadCameras() {
  try {
    cameras = await (await fetch(`/cameras?token=${encodeURIComponent(token)}`)).json();
    render();
    const { freePct } = await (await fetch('/ping')).json();
    document.getElementById('storage').textContent = freePct === undefined ? '' : `Storage: ${freePct} % free`;
  } catch { /* station restarting: next poll */ }
}

// The Pi's own screen is trusted: it gets the token (and the pairing QR) from the loopback-only /pair/info.
pair = await (await fetch('/pair/info')).json();
token = pair.token;
await loadCameras();
updates = createUpdateControl(() => token, () => {
  document.getElementById('devbadge').hidden = updates?.current() !== 'dev';
  document.getElementById('version').textContent = updates?.current() ? `Gym Station ${updates.current()}` : '';
  controls?.refresh();
});
setInterval(loadCameras, 10_000); // keeps camera health fresh

setLogSink((o) => send({ type: 'displayLog', ...o }));
link = connect(token, (m) => {
  if (m.type === 'hello') { if (boot && m.boot !== boot) location.reload(); boot = m.boot; }
  else if (m.type === 'status') { if (m.phones !== phones) dismissed = false; phones = m.phones; render(); }
  else if (m.type === 'refresh') location.reload();
  else if (m.type === 'camerasChanged') loadCameras();
  else if (m.type === 'recording') { m.on ? recording.add(m.cameraId) : recording.delete(m.cameraId); markRecording(recording); }
  else if (m.type === 'screen') { screen = m; render(); }
  else if (m.type === 'setInfo') renderSetInfo(m.info);
  else if (m.type === 'event') renderEvent(m.event);
  else if (m.type === 'live') renderLive(m);
  else if (m.type === 'playback') playback(m);
  else if (m.type === 'overlay') reloadOverlay(m.clipId);
  else if (m.type === 'broadcast') showOnAir(m);
  else if (m.type === 'session') { session = m; showSession(); }
}, undefined, 'display');

// Everyone in front of the camera must know that it is public.
function showOnAir(b) {
  const el = document.getElementById('onair'), where = (b.watchUrl ?? '').replace('https://', '');
  el.hidden = !b.on;
  el.classList.toggle('hiding', !!b.hidden);
  el.textContent = b.hidden ? `LIVE paused · ${where}` : `● LIVE · ${where}`;
}

// Always visible while the station watches the camera on its own (keypoints of everything, video of the sets).
function showSession() {
  const b = document.getElementById('sessionbadge');
  b.hidden = !session.on;
  const { text, warn, saving } = sessionText(session, cameras);
  markSaving(saving);
  b.classList.toggle('warn', warn);
  b.textContent = text;
}

// Nobody reads this page's console: what goes wrong, and how the videos are doing, goes to the station (log + /diagnostics).
const reported = new Set(); // one line per distinct error and time, not one per check
function report(error) {
  const key = JSON.stringify(error);
  if (reported.has(key)) return;
  if (reported.size > 200) reported.clear();
  reported.add(key);
  send({ type: 'displayReport', error });
}
addEventListener('error', (e) => report({ details: e.message, where: `${e.filename}:${e.lineno}` }));
addEventListener('unhandledrejection', (e) => report({ details: String(e.reason?.message ?? e.reason), where: e.reason?.stack?.split('\n')[1]?.trim() }));
setInterval(() => {
  renderDebug();
  for (const { lastError, cameraId, clipId } of liveStats()) if (lastError) report({ cameraId, clipId, ...lastError });
}, 1000);
setInterval(() => { const stats = liveStats(); if (stats.length) send({ type: 'displayReport', stats }); }, 10_000);

// Tell the phone where the recordings are (only when it changes), for its slider and play/pause button.
let told = '[]';
setInterval(() => {
  const panes = playheads(), now = JSON.stringify(panes);
  if (now !== told) { told = now; send({ type: 'playhead', panes }); }
}, 250);
