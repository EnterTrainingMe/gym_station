// When the rests end, as the phones say it (setInfo.restEndsAt). Pure: no clock, no I/O.
// The rule (Jpec, 2026-12-31): almost nobody starts a set more than 30 s before the end of the rest.
export const LEAD_MS = 30_000;
const JUST_NOW_MS = 5_000; // a rest that ended this close to "done" is not the one before that set
const KEEP = 20;

export class Rests {
  #by = new Map(); // whose rest -> [{saidAt, endsAt}], oldest first

  /** A set card arrived at [now]. A rest changed while it runs is replaced; one that disappears was skipped: it ends now. */
  note(info, now) {
    const id = info?.by?.id ?? 0, list = this.#by.get(id) ?? [], last = list.at(-1);
    const endsAt = Number.isFinite(info?.restEndsAt) ? info.restEndsAt : null;
    if (last && last.endsAt > now) {
      last.endsAt = endsAt ?? now;
    } else if (endsAt > now) list.push({ saidAt: now, endsAt });
    this.#by.set(id, list.slice(-KEEP));
  }

  /** The earliest moment a set done at [doneMs] can have begun, or null when no rest is known before it. */
  earliestStart(by, doneMs) {
    const rest = (this.#by.get(by?.id ?? 0) ?? []).findLast((r) => r.endsAt <= doneMs - JUST_NOW_MS);
    return rest ? rest.endsAt - LEAD_MS : null;
  }

  /** [fromMs, toMs] without its part inside a rest (from its announcement to 30 s before its end), or null when all of it is. */
  outside(fromMs, toMs) {
    for (const r of [...this.#by.values()].flat()) {
      const over = r.endsAt - LEAD_MS;
      if (fromMs >= r.saidAt && fromMs < over) fromMs = over;
    }
    return fromMs < toMs ? { fromMs, toMs } : null;
  }
}
