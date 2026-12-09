import { WebSocketServer } from 'ws';

// Phone and display connect to /ws?token=. Everyone receives broadcasts.
export function attachHub(server, isAuthorized, onMessage) {
  const wss = new WebSocketServer({ noServer: true });
  const broadcast = (o, except) => wss.clients.forEach((c) => c !== except && c.readyState === 1 && c.send(JSON.stringify(o)));
  server.on('upgrade', (req, sock, head) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname !== '/ws' || !isAuthorized(u)) return sock.destroy();
    wss.handleUpgrade(req, sock, head, (ws) => wss.emit('connection', ws));
  });
  wss.on('connection', (ws) => ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    onMessage(msg, (o) => broadcast(o), (o) => broadcast(o, ws));
  }));
}
