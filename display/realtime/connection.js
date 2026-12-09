// WebSocket to the station with auto-reconnect. onMessage receives parsed JSON. role: 'display' (this page) | 'phone'.
// Returns {send(obj)}: commands from this page (the mouse controls) use the same protocol as the phone.
export function connect(token, onMessage, onStatus = () => {}, role = 'phone') {
  let ws = null;
  const open = () => {
    ws = new WebSocket(`ws://${location.host}/ws?token=${encodeURIComponent(token)}&role=${role}`);
    ws.onopen = () => onStatus(true);
    ws.onmessage = (e) => onMessage(JSON.parse(e.data));
    ws.onclose = () => { onStatus(false); setTimeout(open, 2000); };
  };
  open();
  return { send: (o) => ws?.readyState === 1 && ws.send(JSON.stringify(o)) };
}
