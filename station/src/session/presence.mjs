const HOLE_MS = 5000; // the pose worker looks at least twice a second: longer without a look = unknown, never "nobody"

/**
 * Until when nobody was in front of the camera, from [fromMs] on: [toMs] = nobody at all, [fromMs] = somebody at once, or not known.
 * [frames] = every look of the pose worker, oldest first: {t, p: points or null when nobody is seen}.
 */
export function emptyUntil(frames, fromMs, toMs) {
  let last = fromMs, looked = false;
  for (const f of frames) {
    if (f.t < fromMs) continue;
    if (f.t > toMs) break;
    if (f.p || f.t - last > HOLE_MS) return last;
    last = f.t; looked = true;
  }
  return !looked || toMs - last > HOLE_MS ? last : toMs;
}
