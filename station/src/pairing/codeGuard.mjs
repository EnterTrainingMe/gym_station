import { timingSafeEqual } from 'node:crypto';

/**
 * A 5-digit code is easy to type and easy to guess, so wrong tries are capped for the whole station (not per client:
 * a LAN has many addresses): `max` failures per `windowMs`, then everything is refused until the window has passed.
 * shortcut: in-memory, resets on restart; fine on a home LAN, rework if the station is ever exposed.
 */
export function makeCodeGuard(code, { max = 5, windowMs = 60_000, now = Date.now } = {}) {
  const expected = Buffer.from(code);
  let failures = []; // timestamps of recent wrong tries
  return function check(given) {
    const t = now();
    failures = failures.filter((f) => t - f < windowMs);
    if (failures.length >= max) return 'locked';
    const g = Buffer.from(String(given ?? ''));
    if (g.length === expected.length && timingSafeEqual(g, expected)) return 'ok';
    failures.push(t);
    return 'wrong';
  };
}
