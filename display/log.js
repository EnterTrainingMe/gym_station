// Everything the display decides is also sent to the station's log ({type:'displayLog'}): nobody reads this page's console
// on a TV. A [key] makes consecutive identical entries one line (a state that lasts, a tick that repeats).
let sink = () => {};
const last = new Map();
export const setLogSink = (fn) => { sink = fn; };
export function dlog(event, data = {}, key = null) {
  if (key !== null) { if (last.get(event) === key) return; last.set(event, key); }
  try { sink({ event, ...data }); } catch { /* logging must never break the player */ }
}
