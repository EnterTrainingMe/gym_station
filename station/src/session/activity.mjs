// Turns one motion sample per second into "something happened here" intervals. Pure: no clock, no I/O.
export const DEFAULTS = {
  minAbs: 0.004,    // below this share of changed pixels nothing counts (camera noise)
  ratio: 3,         // active = this many times the quiet floor of the scene
  floorAlpha: 0.02, // how fast the floor follows a changing scene (only learns while quiet, so a long set cannot raise it)
  padPreS: 8,       // video kept before the first motion (walking to the bar, setting up)
  padPostS: 8,      // ... and after the last one (re-racking)
  mergeGapS: 20,    // quieter than this for longer = the set is over; shorter pauses (breathing between reps) stay one clip
  minActiveS: 4,    // fewer active seconds than this = someone walking past, not a set
  maxLenS: 100,     // the ring buffer holds 180 s: a long burst is cut in chunks long before it falls out of it
};

export class ActivityTracker {
  constructor(opts = {}) {
    this.o = { ...DEFAULTS, ...opts };
    this.floor = 0;
    this.cur = null; // {first, last, n, cont}
  }

  /** Is motion going on right now (drives how often the pose worker looks)? */
  get active() { return this.cur !== null; }

  threshold(scale = 1) { return Math.max(this.o.minAbs, this.o.ratio * this.floor) * scale; }

  /**
   * One sample: [t] epoch seconds, [e] changed-pixel share 0..1, [scale] threshold multiplier (< 1 = more eager, e.g. rest almost over).
   * Returns the intervals that just became final: [{fromS, toS, activeS}] (epoch seconds, pads included).
   */
  push(t, e, scale = 1) {
    const { o } = this, out = [];
    if (e > this.threshold(scale)) {
      if (!this.cur) this.cur = { first: t, last: t, n: 0, cont: false };
      this.cur.last = t;
      this.cur.n++;
    } else {
      this.floor += o.floorAlpha * (e - this.floor);
    }
    const c = this.cur;
    if (c && t - c.last > o.mergeGapS) out.push(...this.#close());
    else if (c && c.last - c.first >= o.maxLenS) {
      out.push({ fromS: c.first - (c.cont ? 0 : o.padPreS), toS: c.last, activeS: c.n });
      this.cur = { first: c.last, last: c.last, n: 1, cont: true };
    }
    return out;
  }

  /** The session ends: whatever is open is final now. */
  flush() { return this.#close(); }

  #close() {
    const c = this.cur;
    this.cur = null;
    if (!c || (c.n < this.o.minActiveS && !c.cont)) return [];
    return [{ fromS: c.first - (c.cont ? 0 : this.o.padPreS), toS: c.last + this.o.padPostS, activeS: c.n }];
  }
}

/** Rest almost over / just over = the lifter is likely to start: be more eager (threshold x0.6) from 15 s before to 90 s after. */
export function hintScale(restEndsAtMs, nowMs) {
  if (!Number.isFinite(restEndsAtMs)) return 1;
  const d = nowMs - restEndsAtMs;
  return d >= -15_000 && d <= 90_000 ? 0.6 : 1;
}
