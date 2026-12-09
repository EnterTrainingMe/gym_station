// WebSocket to the station with auto-reconnect. onMessage receives parsed JSON. role: 'display' (this page) | 'phone'.
export function connect(token, onMessage, onStatus = () => {}, role = 'phone') {
  const open = () => {
    const ws = new WebSocket(`ws://${location.host}/ws?token=${encodeURIComponent(token)}&role=${role}`);
    ws.onopen = () => onStatus(true);
    ws.onmessage = (e) => onMessage(JSON.parse(e.data));
    ws.onclose = () => { onStatus(false); setTimeout(open, 2000); };
  };
  open();
}
