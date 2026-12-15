import { WebSocketServer } from 'ws';

// Phone and display connect to /ws?token=[&role=display]. Everyone receives broadcasts.
// The hub also tells everyone how many PHONES are connected: the display shows the pairing QR while there are none.
// A phone whose socket drops without saying {type:"bye"} (iOS suspends it in the background) still counts for graceMs, so
// the QR does not pop up every time the app is backgrounded. A phone that goes out of reach is forgotten when that ends.
export function attachHub(server, isAuthorized, onMessage, snapshot = () => [], { graceMs = Number(process.env.PHONE_GRACE_S ?? 600) * 1000 } = {}) {
  const wss = new WebSocketServer({ noServer: true });
  const roles = new Map(); // ws -> 'phone' | 'display'
  const broadcast = (o, except) => wss.clients.forEach((c) => c !== except && c.readyState === 1 && c.send(JSON.stringify(o)));
  const away = new Set(); // timers of phones that dropped without a goodbye
  const phones = () => [...roles.values()].filter((r) => r === 'phone').length + away.size;
  const forgetAway = () => { away.forEach((t) => clearTimeout(t.timer)); away.clear(); };
  const announce = () => broadcast({ type: 'status', phones: phones() });

  server.on('upgrade', (req, sock, head) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname !== '/ws' || !isAuthorized(u)) return sock.destroy();
    wss.handleUpgrade(req, sock, head, (ws) => {
      roles.set(ws, u.searchParams.get('role') === 'display' ? 'display' : 'phone');
      wss.emit('connection', ws);
    });
  });
  wss.on('connection', (ws) => {
    announce();
    for (const m of snapshot()) ws.send(JSON.stringify(m)); // the current screen / set info, so a late client is in sync
    let bye = false;
    ws.on('close', () => {
      const wasPhone = roles.get(ws) === 'phone';
      roles.delete(ws);
      if (wasPhone && !bye && graceMs > 0) {
        const slot = { timer: setTimeout(() => { away.delete(slot); announce(); }, graceMs) };
        slot.timer.unref();
        away.add(slot);
      }
      announce();
    });
    ws.on('message', (raw) => {
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'bye') { bye = true; forgetAway(); announce(); return; } // the user disconnected on purpose
      onMessage(msg, (o) => broadcast(o));
    });
  });
  return { broadcast, phones };
}
