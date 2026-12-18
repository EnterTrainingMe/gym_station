// Full-screen help while nobody can control the station: pairing QR (no phone connected) or "add a camera" (none yet).
const el = document.getElementById('setup');

/** Returns whether the overlay is showing. dismissed = the user closed it from the screen controls. */
export function renderSetup({ pair, phones, cameraCount, force = false, dismissed = false, onClose = () => {} }) {
  const needPhone = force || phones === 0, needCamera = cameraCount === 0; // force = the user asked for the QR from the screen controls
  el.hidden = dismissed || !(needPhone || needCamera);
  el.classList.toggle('dialog', force); // asked for from the screen: a dialog over the picture, not the whole screen
  if (el.hidden) return false;
  if (!pair || pair.error) {
    el.innerHTML = '<div class="card"><div><h1>No network</h1><p>The station has no local network address. Plug in the Ethernet cable or connect Wi-Fi, then reload.</p></div></div>';
    addClose(onClose);
    return true;
  }
  const steps = needPhone
    ? ['Open the ETM app', 'Go to <b>Gym station</b>', 'Tap <b>Scan QR code</b> and point the phone at this screen']
    : ['Phone connected ✓', 'Tap <b>Add a camera</b> in the app', 'Pick your Tapo camera and enter its <b>camera account</b>'];
  el.innerHTML = `<div class="card"><div class="qr">${needPhone ? pair.svg : ''}</div>
    <div><h1>${needPhone ? 'Pair your phone' : 'Add your first camera'}</h1><ol>${steps.map((s) => `<li>${s}</li>`).join('')}</ol>
    <p class="net">${networkLine(pair.network)}</p>
    <p class="${needPhone ? 'hint' : 'small'}">${needPhone
      ? `No camera on the phone? In the app enter the address <b>${pair.host}:${pair.port}</b> and the code <b class="code">${pair.code}</b>`
      : `${pair.host}:${pair.port}`}</p></div></div>`;
  addClose(onClose);
  return true;
}

/** "Wi-Fi TP-Link_5GHz · 192.168.1.60": the phone must be on the same network to reach the station. */
function networkLine(n) {
  if (!n) return '';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const name = n.type === 'wifi' ? `Wi-Fi <b>${esc(n.ssid ?? n.interface)}</b>` : `Ethernet (${esc(n.interface)})`;
  return `${name} · ${esc(n.address)}<br><span class="small">Your phone must be on this network</span>`;
}

function addClose(onClose) {
  const b = document.createElement('button');
  b.className = 'close';
  b.textContent = '✕ Close';
  b.onclick = onClose;
  el.querySelector('.card').append(b);
}
addEventListener('keydown', (e) => { if (e.key === 'Escape') el.querySelector('.close')?.click(); });
