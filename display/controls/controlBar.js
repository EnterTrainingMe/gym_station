// Mouse-only controls on the Pi screen (no keyboard needed). Shown when the mouse moves, hidden after a few seconds.
// Fullscreen is the page's own (Fullscreen API), so "Exit fullscreen" brings the desktop bar back.
const bar = document.getElementById('controls');
const HIDE_AFTER_MS = 4000;
let timer = 0;

function button(label, onClick, { active = false } = {}) {
  const b = document.createElement('button');
  b.textContent = label;
  b.className = active ? 'active' : '';
  b.onclick = onClick;
  return b;
}

/** actions: { getCameras, getCurrent, getPairOpen, getUpdate, onCamera(id), onLive(), onPair() } */
export function initControls(actions) {
  const render = () => {
    const items = [];
    const cameras = actions.getCameras();
    if (cameras.length > 1) for (const c of cameras) items.push(button(c.name, () => actions.onCamera(c.id), { active: c.id === actions.getCurrent() }));
    items.push(button('Live', actions.onLive));
    const update = actions.getUpdate();
    if (update) items.push(button(update.label, () => update.install?.(), { active: Boolean(update.install) }));
    items.push(button(actions.getPairOpen() ? 'Close' : 'Pair phone', actions.onPair, { active: actions.getPairOpen() }));
    items.push(button(document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen', toggleFullscreen));
    bar.replaceChildren(...items);
  };
  const wake = () => {
    render();
    bar.hidden = false;
    document.body.classList.remove('idle');
    clearTimeout(timer);
    timer = setTimeout(function hide() {
      if (bar.matches(':hover')) { timer = setTimeout(hide, HIDE_AFTER_MS); return; } // don't vanish under the pointer
      bar.hidden = true;
      document.body.classList.add('idle'); // also hides the mouse cursor
    }, HIDE_AFTER_MS);
  };
  document.getElementById('hot').addEventListener('mousemove', wake);
  addEventListener('mousemove', wake);
  addEventListener('mousedown', wake);
  addEventListener('fullscreenchange', wake);
  document.body.classList.add('idle');
  wake(); // visible for a few seconds at start, so it is discoverable
  return { refresh: () => { if (!bar.hidden) render(); } };
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}
