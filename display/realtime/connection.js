// WebSocket to the station with auto-reconnect. onMessage receives parsed JSON.
export function connect(token, onMessage, onStatus = () => {}) {
  const open = () => {
    const ws = new WebSocket(`ws://${location.host}/ws?token=${encodeURIComponent(token)}`);
    ws.onopen = () => onStatus(true);
    ws.onmessage = (e) => onMessage(JSON.parse(e.data));
    ws.onclose = () => { onStatus(false); setTimeout(open, 2000); };
  };
  open();
}
