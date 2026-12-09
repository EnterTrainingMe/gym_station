import { WebSocketServer } from 'ws';

// Phone and display connect to /ws?token=[&role=display]. Everyone receives broadcasts.
// The hub also tells everyone how many PHONES are connected: the display shows the pairing QR while there are none.
export function attachHub(server, isAuthorized, onMessage, snapshot = () => []) {
  const wss = new WebSocketServer({ noServer: true });
  const roles = new Map(); // ws -> 'phone' | 'display'
  const broadcast = (o, except) => wss.clients.forEach((c) => c !== except && c.readyState === 1 && c.send(JSON.stringify(o)));
  const phones = () => [...roles.values()].filter((r) => r === 'phone').length;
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
    ws.on('close', () => { roles.delete(ws); announce(); });
    ws.on('message', (raw) => {
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      onMessage(msg, (o) => broadcast(o));
    });
  });
  return { broadcast };
}
