// The clock of one camera: which finished segment holds which wall-clock moment. Pure (the caller passes the time).
// The delayed view, the clips and everything measured on them are placed with it, so they always agree.
const OFFSET_WINDOW = 30; // segments over which the smallest arrival delay is looked for

export class SegmentIndex {
  #segs = []; #seq = 0; #run = -1; #offsets = [];

  /** ffmpeg (re)started: its media time starts over, and footage is missing before it. */
  newRun() { this.#run++; this.#offsets = []; }

  /**
   * ffmpeg finished [name], media time startS..endS, and said so at [nowMs]. Lines arrive late by a varying network
   * delay, never early: the smallest (arrival - media time) seen lately is the one without jitter.
   */
  add({ name, startS, endS }, nowMs) {
    this.#offsets.push(nowMs - endS * 1000);
    if (this.#offsets.length > OFFSET_WINDOW) this.#offsets.shift();
    const offset = Math.min(...this.#offsets);
    const seg = { seq: this.#seq++, run: this.#run, name, startMs: Math.round(offset + startS * 1000), endMs: Math.round(offset + endS * 1000), durS: endS - startS };
    this.#segs.push(seg);
    return seg;
  }

  /** Finished segments, oldest first: [{seq, run, name, startMs, endMs, durS}]. `seq` never changes and grows by 1. */
  list() { return this.#segs; }

  last() { return this.#segs.at(-1); }

  /** Every segment with footage between the two moments. */
  covering(fromMs, toMs) { return this.#segs.filter((s) => s.endMs > fromMs && s.startMs < toMs); }

  /** Forgets what ended before [limitMs]; returns it (the caller deletes the files). */
  dropBefore(limitMs) {
    const gone = this.#segs.filter((s) => s.endMs < limitMs);
    this.#segs = this.#segs.filter((s) => s.endMs >= limitMs);
    return gone;
  }
}

/** One line of ffmpeg's `-segment_list_type csv`: `seg_x.ts,start,end`. Null when it is something else. */
export function parseSegmentLine(line) {
  const m = /^(?:.*\/)?([\w-]+\.ts),([\d.]+),([\d.]+)\s*$/.exec(line);
  const startS = Number(m?.[2]), endS = Number(m?.[3]);
  return m && endS > startS ? { name: m[1], startS, endS } : null;
}
