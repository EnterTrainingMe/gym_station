// Pure maths of the delayed view: wall-clock moments <-> positions in the player. frags = [{start, duration, programDateTime}]
// (hls.js fragments, oldest first; programDateTime = epoch ms, from the station's segment index).

/** Wall-clock ms shown at player position [pos] (s), or null outside the footage. */
export function wallAt(frags, pos) {
  const f = frags.find((x) => pos >= x.start - 0.05 && pos < x.start + x.duration);
  return f ? f.programDateTime + (pos - f.start) * 1000 : null;
}

/** Where to play [wallMs]: {pos}, or why not: {waitS} (footage is younger than that), {gap: true} (camera was out), {ended: true} (nothing newer). */
export function locate(frags, wallMs) {
  if (!frags.length) return { waitS: null };
  if (wallMs < frags[0].programDateTime) return { waitS: Math.ceil((frags[0].programDateTime - wallMs) / 1000) };
  // Segment edges are known to a few ms only: a hole smaller than this is no hole.
  const i = frags.findLastIndex((f) => f.programDateTime <= wallMs), f = frags[i], into = (wallMs - f.programDateTime) / 1000;
  if (into < f.duration) return { pos: f.start + into };
  const next = frags[i + 1];
  if (!next) return { ended: true };
  return (next.programDateTime - f.programDateTime) / 1000 - f.duration < 0.5 ? { pos: next.start } : { gap: true };
}

/** What to do about being [aheadS] seconds ahead (+) or behind (-): a new position is worth a jump only when far off. */
export function correction(aheadS) {
  if (Math.abs(aheadS) > 2) return { jump: true };
  return { rate: Math.abs(aheadS) < 0.1 ? 1 : 1 - Math.max(-0.05, Math.min(0.05, aheadS * 0.1)) };
}
