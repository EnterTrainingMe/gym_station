import { readFile } from 'node:fs/promises';
import { ringPlaylist } from '../buffer/delayed.mjs';
import { checkTarget } from '../clips/upload.mjs';
import { StationError, redact } from '../errors/errors.mjs';
import { log } from '../logging/log.mjs';

// The public live page (docs/protocol.md, "Going live"): the ring's own segments go to the video storage as they are, viewers
// read them there. Nothing is re-encoded and no viewer ever reaches the station.
const LISTED = 6;              // segments in the playlist: what a player needs to start
const MAX_WAITING = 2;         // a slow network skips footage instead of falling further behind
const LINGER_MS = 10_000;      // the athlete is still on the platform when the lift is over
const HEARTBEAT_MS = 15_000;   // the page calls a silent station "not live" after 45 s
const STATE_GAP_MS = 1100;     // the storage takes one write per second on the same name
const LAG_MS = 30_000;
const PUT_TIMEOUT_MS = 15_000;

/** What the public may read of the current set: never the coach's cue, nor somebody else's set. */
const publicInfo = (info, owner) => (info && owner && info.by?.id === owner.id
  ? { name: info.by.name, exercise: info.exercise, set: info.set, weight: info.weight, reps: info.reps, restEndsAt: info.restEndsAt, lang: info.lang } : undefined);
/** While the platform is hidden the ranking stays, not who is on the platform. */
const publicEvent = (event, hidden) => (event ? { ...event, ...(hidden && { current: undefined }) } : undefined);

async function putBody({ url, headers }, body) {
  const r = await fetch(url, { method: 'PUT', headers, body, signal: AbortSignal.timeout(PUT_TIMEOUT_MS), redirect: 'error' });
  await r.arrayBuffer();
  if (!r.ok) throw new Error(`storage answered ${r.status}`);
}

export function createBroadcast({ broadcast = () => {}, put = putBody, read = readFile, now = Date.now, gapMs = STATE_GAP_MS }) {
  let b = null;                    // the stream: {cameraId, by, targets, watchUrl, startedAt, ...}
  let event = null, setInfo = null;
  const hiding = new Set();        // why the platform is hidden: 'private' (refused), 'lift' (only for the athlete), 'hand'
  let hiddenUntil = 0, lingering = null;
  let stateChain = Promise.resolve(), stateAsked = false;

  const hidden = () => hiding.size > 0 || now() < hiddenUntil;
  const info = () => (b ? { on: true, cameraId: b.cameraId, watchUrl: b.watchUrl, startedAt: b.startedAt, hidden: hidden(), hand: hiding.has('hand'), lagging: now() - b.droppedAt < LAG_MS } : { on: false });
  let told = '';
  const tell = () => { const i = JSON.stringify(info()); if (i !== told) { told = i; broadcast({ type: 'broadcast', ...info() }); } };

  const stateNow = (onAir) => JSON.stringify(onAir
    ? { onAir: true, hidden: hidden(), at: now(), event: publicEvent(event, hidden()), info: hidden() ? undefined : publicInfo(setInfo, b?.by) }
    : { onAir: false, at: now() });

  /** The page's data. Several changes while one is being sent = one more sending, with the latest. */
  function sendState() {
    if (!b || stateAsked) return;
    stateAsked = true;
    const mine = b;
    stateChain = stateChain.then(async () => {
      stateAsked = false;
      if (b !== mine) return;
      const sent = await put(mine.targets.state, stateNow(true)).then(() => true, (e) => { log('warn', 'broadcast_state_failed', { message: redact(e.message) }); });
      await new Promise((r) => setTimeout(r, gapMs));
      if (!sent && b === mine) sendState(); // "hidden" must not wait for the next heartbeat
    });
  }

  /** Every finished ring segment, of every camera. */
  function offer(cameraId, path, seg) {
    if (!b || !seg || cameraId !== b.cameraId) return;
    // A segment that began while hidden still shows that moment.
    if (hiding.size > 0 || seg.startMs < hiddenUntil) return;
    b.waiting.push({ path, seg });
    while (b.waiting.length > MAX_WAITING) { b.waiting.shift(); b.droppedAt = now(); }
    tell();
    const mine = b;
    mine.sending ??= pump(mine).finally(() => { mine.sending = null; });
  }

  async function pump(mine) {
    while (b === mine && mine.waiting.length) {
      const { path, seg } = mine.waiting.shift(), hides = mine.hides;
      const slot = mine.targets.segments[mine.seq % mine.targets.segments.length], n = mine.seq;
      try {
        await put(slot, await read(path));
        if (b !== mine || mine.hides !== hides) continue; // hidden or stopped meanwhile: not listed
        const last = mine.last;
        if (last && (last.run !== seg.run || last.seq + 1 !== seg.seq)) mine.run++; // footage is missing between the two
        mine.last = seg;
        mine.seq++;
        // ?n= : a name used again is another address for every cache.
        mine.listed = [...mine.listed, { seq: n, run: mine.run, startMs: seg.startMs, durS: seg.durS, uri: `${slot.url.pathname.split('/').at(-1)}?n=${n}` }].slice(-LISTED);
        await put(mine.targets.playlist, ringPlaylist(mine.listed, (s) => s.uri));
      } catch (e) {
        mine.droppedAt = now();
        log('warn', 'broadcast_send_failed', { message: redact(e.message) }); // never the address: it is signed
      }
      tell();
    }
  }

  function start({ cameraId, by, watchUrl, targets }) {
    if (!Array.isArray(targets?.segments) || targets.segments.length <= LISTED * 2 || targets.segments.length > 100) throw new StationError('UNKNOWN', 'targets are missing');
    const checked = { playlist: checkTarget(targets.playlist), state: checkTarget(targets.state), segments: targets.segments.map(checkTarget) };
    if (b) clearInterval(b.timer);
    hiding.delete('hand');
    const startedAt = now();
    // The names are the same from one stream to the next, so the numbers must not be: they start at the time.
    b = { cameraId, by, watchUrl, targets: checked, startedAt, waiting: [], listed: [], seq: Math.floor(startedAt / 1000), run: 0, last: null, sending: null, hides: 0, droppedAt: 0 };
    b.timer = setInterval(() => { sendState(); tell(); }, HEARTBEAT_MS);
    b.timer.unref();
    log('info', 'broadcast_started', { cameraId });
    stateAsked = false;
    sendState();
    tell();
    return info();
  }

  async function stop(why = 'user') {
    if (!b) return info();
    const { targets, timer } = b;
    clearInterval(timer);
    b = null;
    log('info', 'broadcast_stopped', { why });
    tell();
    const last = stateChain = stateChain.then(async () => {
      if (b) return; // started again meanwhile
      for (let i = 0; i < 3; i++) {
        try { await put(targets.state, stateNow(false)); break; } catch (e) { log('warn', 'broadcast_state_failed', { message: redact(e.message) }); }
      }
      await put(targets.playlist, '#EXTM3U\n').catch(() => {});
    });
    await last;
    return info();
  }

  /** Hides or shows the platform on the public page. Showing again waits until the athlete has left it. */
  function hide(why, on) {
    if (on) {
      hiding.add(why);
      if (b) { b.hides++; b.waiting = []; b.listed = []; }
    } else {
      if (!hiding.delete(why)) return;
      if (hiding.size === 0) {
        hiddenUntil = now() + LINGER_MS;
        clearTimeout(lingering);
        lingering = setTimeout(() => { sendState(); tell(); }, LINGER_MS + 50);
        lingering.unref();
      }
    }
    sendState();
    tell();
  }

  return {
    start, stop, hide, offer, info,
    noteEvent(e) { event = e; sendState(); },
    noteSetInfo(i) { setInfo = i; sendState(); },
    idle: async () => { await b?.sending; await stateChain; },
  };
}
