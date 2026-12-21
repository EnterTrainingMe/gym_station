// A weightlifting / powerlifting event run from the phone (docs/protocol.md, "Event"). The station shows what the phone says
// (ranking, who is on the bar, who gets ready) and tags the footage; it computes no result and stores no name.
const VIEWS = ['board', 'lift'];
const PLATES = [25, 20, 15, 10, 5, 2.5, 2, 1.5, 1, 0.5];
const STATES = ['missing', 'pending', 'done', 'failed'];
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined) || undefined;
const id = (v) => (Number.isInteger(v) && v > 0 ? v : undefined);
const drop = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** Whose lift a recording is: {eventId, userId?, referenceSetId?}. Without an athlete it is an "Unknown" one. Null = not an event. */
export function cleanLift(l) {
  const eventId = id(l?.eventId), userId = id(l?.userId), referenceSetId = id(l?.referenceSetId);
  if (!eventId) return null;
  return userId && referenceSetId ? { eventId, userId, referenceSetId } : { eventId };
}

/** What to put on the bar: {bar, collar, plates: one side, inside to outside}. Undefined when it makes no sense. */
export function cleanLoading(l) {
  if (!l || !(l.bar > 0 && l.bar <= 50) || !Array.isArray(l.plates) || l.plates.length > 16 || !l.plates.every((p) => PLATES.includes(p))) return undefined;
  return { bar: l.bar, collar: l.collar > 0 && l.collar <= 5 ? l.collar : 0, plates: l.plates, ...(l.missing > 0 && { missing: l.missing }) };
}

const lifter = (l) => (str(l?.name, 60) ? drop({ name: str(l.name, 60), exercise: str(l.exercise, 80), attempt: str(l.attempt, 20), weight: str(l.weight, 20), loading: cleanLoading(l.loading) }) : undefined);

/** Phone message -> a clean event, or null (the event is over). */
export function cleanEvent(e) {
  const eventId = id(e?.id);
  if (!eventId) return null;
  const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
  const current = lifter(e.current);
  return drop({
    id: eventId,
    title: str(e.title, 120),
    lang: ['en', 'fr', 'pl'].includes(e.lang) ? e.lang : 'en',
    view: VIEWS.includes(e.view) ? e.view : 'board',
    columns: list(e.columns, 12).map((c) => ({ name: str(c?.name, 60) ?? '', attempts: Number.isInteger(c?.attempts) ? Math.min(10, Math.max(1, c.attempts)) : 1 })), // one per exercise
    rows: list(e.rows, 100).map((r) => ({ name: str(r?.name, 60) ?? '?', total: str(r?.total, 20) ?? '', cells: list(r?.cells, 40).map((c) => ({ text: str(c?.text, 20) ?? '', state: STATES.includes(c?.state) ? c.state : 'missing' })) })),
    current: current && drop({ ...current, endsAt: Number.isFinite(e.current.endsAt) ? e.current.endsAt : undefined, result: ['good', 'no'].includes(e.current.result) ? e.current.result : undefined }),
    next: list(e.next, 3).map(lifter).filter(Boolean),
  });
}
