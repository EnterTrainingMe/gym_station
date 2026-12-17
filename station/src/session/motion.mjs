// Motion from raw rgb24 frames. Pure.
const PIXEL_DELTA = 25;   // a sampled pixel "changed" when its green value moved by more than this (0..255)
const STRIDE = 3;         // look at one pixel in 3 per axis: plenty to see a person move, 9x cheaper
const GLOBAL_CHANGE = 0.6; // more of the picture than this changed at once = exposure / IR switch, not a person

/** Share (0..1) of sampled pixels that changed between two rgb24 frames of w x h. */
export function frameEnergy(a, b, w, h) {
  let changed = 0, seen = 0;
  for (let y = 0; y < h; y += STRIDE) {
    for (let x = 0, i = (y * w) * 3 + 1; x < w; x += STRIDE, i += 3 * STRIDE) {
      seen++;
      if (Math.abs(a[i] - b[i]) > PIXEL_DELTA) changed++;
    }
  }
  const e = changed / seen;
  return e > GLOBAL_CHANGE ? 0 : e;
}

/** Averages frame energies into one value per wall-clock second. add() returns the finished seconds [{t, e}]. */
export class PerSecond {
  #sec = null; #sum = 0; #n = 0;
  add(tMs, e) {
    const s = Math.floor(tMs / 1000), out = [];
    if (this.#sec !== null && s !== this.#sec) { out.push({ t: this.#sec, e: this.#sum / this.#n }); this.#sum = 0; this.#n = 0; }
    this.#sec = s; this.#sum += e; this.#n++;
    return out;
  }
}
