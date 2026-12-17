// A recording's overlay: what was measured on it, and the part of the clip that is the set.
// overlay = {range?, videoStartMs?, fps?, measures?, pose?: [[t, x1,y1 .. x12,y12]]} (docs/protocol.md).
import { overlayView } from './overlayView.js';

export const fetchOverlay = (clipId, token) => fetch(`/clips/${encodeURIComponent(clipId)}/overlay?token=${encodeURIComponent(token)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);

export function attachOverlay(el, clipId, player, token) {
  const view = overlayView(el, player.video);
  let stopped = false;
  async function reload() {
    const o = await fetchOverlay(clipId, token);
    if (!o || stopped) return;
    player.setSource(o);
    player.setRange(o.range);
    view.show(o);
  }
  return { reload, loaded: reload(), stop() { stopped = true; view.stop(); } };
}
