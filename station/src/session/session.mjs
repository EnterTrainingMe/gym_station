import { mkdir, writeFile, readFile, appendFile, rm, statfs, readdir } from 'node:fs/promises';
import { ActivityTracker, hintScale } from './activity.mjs';
import { startWatcher } from './watcher.mjs';
import { sweepAutoClips } from './cleanup.mjs';
import { restreamUrl } from '../live/go2rtc.mjs';
import { cutFrom } from '../clips/clips.mjs';
import { log } from '../logging/log.mjs';

const GB = 1024 ** 3;
const MAX_MS = Number(process.env.SESSION_MAX_HOURS ?? 4) * 3600e3;   // a forgotten session stops itself
const EVENT_MAX_MS = Math.max(MAX_MS, 12 * 3600e3);                   // a competition: 225 lifts take a whole day
const MIN_FREE = Number(process.env.MIN_FREE_GB ?? 2) * GB;           // below: no more cuts; below half: the session stops
const NO_PHONE_MS = 15 * 60e3;                                       // nobody connected (the hub already forgives 10 min of backgrounding)
const RESUME_MS = 10 * 60e3;                                         // a Pi that rebooted resumes a session this fresh
const TICK_MS = 30_000;
const MANUAL_SLACK_MS = 20_000;
const PEOPLE_MS = 2 * 3600e3;                                        // somebody not heard of for that long has left the platform
const TRACK_MS = 180_000, TRACK_STEP_MS = 180;                       // keypoints kept in memory, as long as the ring's footage, 5 per second

const inGb = (bytes) => Math.round(bytes / GB * 10) / 10;
const freeBytesOf = async (dir) => { const f = await statfs(dir).catch(() => null); return f ? f.bavail * f.bsize : Infinity; };

/**
 * The session = "the station watches the camera(s) for me": keypoints of the WHOLE session (piped to the pose worker) and
 * video for the parts where something moved only, cut straight from the ring buffer when the movement is over. Rest is never stored.
 * Everything is kept under data/sessions/<id>/ (events.jsonl = motion per second, set info, cuts; <camera>/kp_*.jsonl.gz).
 */
export function createSessions({ dataDir, manager, broadcast = () => {}, phones = () => 1, onClip = () => {}, onKeypoints = () => {}, makeRoom = async () => 0, onStop = () => {}, cut = cutFrom(manager), watch = startWatcher, source = restreamUrl, free: freeBytes = () => freeBytesOf(dataDir), now = Date.now }) {
  const root = `${dataDir}/sessions`;
  let stoppedWhy = null;     // why the last session stopped (or could not start) without the user asking
  let eventId = null;        // the competition running: longer session, and what it cuts belongs to that event
  let s = null;              // {id, startedAt, cams: Map(cameraId -> {tracker, watcher}), warnings: Set, manual: [], open: Map, restEndsAt, queue: [], chain, timer, lowDisk, noPhoneSince}

  const people = new Map();  // user id -> last time their phone said something
  const shared = () => [...people.values()].filter((at) => now() - at < PEOPLE_MS).length > 1;

  const info = () => (s
    ? { on: true, id: s.id, startedAt: s.startedAt, cameras: [...s.cams.keys()], ...(shared() && { shared: true }), ...(s.warnings.size && { warnings: [...s.warnings] }) }
    : { on: false, ...(stoppedWhy && { reason: stoppedWhy }) });
  const announce = () => broadcast({ type: 'session', ...info() });
  const warn = (code, message) => { if (s && !s.warnings.has(code)) { s.warnings.add(code); log('warn', 'session_warning', { code, message }); announce(); } };

  const ev = (o) => s?.queue.push(JSON.stringify({ t: now(), ...o }));
  const flushEvents = async () => {
    if (!s?.queue.length) return;
    const lines = s.queue.splice(0).join('\n') + '\n';
    await appendFile(`${root}/${s.id}/events.jsonl`, lines).catch((e) => log('warn', 'session_events_failed', { message: e.message }));
  };
  const writeActive = () => writeFile(`${root}/active.json`, JSON.stringify({ id: s.id, startedAt: s.startedAt, lastBeat: now() })).catch(() => {});

  /** Free space, once the oldest archived footage has made room: recording must go on, it only suffers when none is left. */
  async function freeAfterRoom() {
    const free = await freeBytes();
    if (free >= MIN_FREE * 1.5 || (await makeRoom(MIN_FREE * 1.75 - free)) <= 0) return free; // small steps: the footage is the thing to keep
    return freeBytes();
  }
  const noteDisk = (free) => {
    if (free < MIN_FREE && !s.lowDisk) { s.lowDisk = true; warn('DISK_LOW', `${inGb(free)} GB free`); }
    if (free >= MIN_FREE * 1.5) s.lowDisk = false;
  };

  function enqueueCut(cameraId, iv) {
    const sess = s;
    sess.chain = sess.chain.then(async () => {
      const fromMs = iv.fromS * 1000, toMs = Math.min(iv.toS * 1000, now());
      const mine = [...sess.manual, ...[...sess.open].map(([cam, from]) => ({ cameraId: cam, from, to: now() }))];
      // [exact] = one lifter's set on a shared platform: only that set is covered, what goes beyond it may be somebody else's.
      const covers = (m) => (m.exact ? m.from - MANUAL_SLACK_MS <= fromMs && m.to + MANUAL_SLACK_MS >= toMs : m.from - MANUAL_SLACK_MS < toMs && m.to + MANUAL_SLACK_MS > fromMs);
      if (mine.some((m) => m.cameraId === cameraId && covers(m))) {
        sess.queue.push(JSON.stringify({ t: now(), type: 'skip', cameraId, why: 'recorded by hand', fromMs, toMs }));
        return; // the phone's own clip of that set exists: no duplicate
      }
      if (sess.lowDisk) { sess.queue.push(JSON.stringify({ t: now(), type: 'skip', cameraId, why: 'disk low', fromMs, toMs })); return; }
      try {
        const clipId = await cut(dataDir, cameraId, fromMs, toMs, { auto: true, sessionId: sess.id, activeS: iv.activeS, ...(eventId && { lift: { eventId } }) });
        sess.queue.push(JSON.stringify({ t: now(), type: 'clip', cameraId, clipId, fromMs, toMs, activeS: iv.activeS }));
        broadcast({ type: 'autoClip', cameraId, clipId });
        onClip(clipId);
        await sweepAutoClips(dataDir);
      } catch (e) {
        log('warn', 'auto_clip_failed', { cameraId, code: e.code, message: e.message });
        sess.queue.push(JSON.stringify({ t: now(), type: 'cutFailed', cameraId, code: e.code ?? 'UNKNOWN', fromMs, toMs }));
      }
    });
  }

  function addCamera(c) {
    const tracker = new ActivityTracker(), track = { aspect: 0, frames: [] };
    const watcher = watch({
      cameraId: c.id, source: source(c.id), poseDir: `${root}/${s.id}/${c.id}`,
      onKeypoints: (frame, aspect) => {
        onKeypoints(c.id, frame, aspect);
        if (!frame.p || frame.t - (track.frames.at(-1)?.t ?? 0) < TRACK_STEP_MS) return;
        track.aspect = aspect;
        track.frames.push(frame);
        while (track.frames[0].t < frame.t - TRACK_MS) track.frames.shift();
      },
      isActive: () => tracker.active,
      onError: (code, message) => warn(code, message),
      onSecond: ({ t, e }) => {
        if (!s) return;
        s.queue.push(`{"t":${t * 1000},"cam":${JSON.stringify(c.id)},"m":${+e.toFixed(4)}}`);
        for (const iv of tracker.push(t, e, hintScale(s.restEndsAt, t * 1000))) enqueueCut(c.id, iv);
      },
    });
    s.cams.set(c.id, { tracker, watcher, track });
    ev({ type: 'camera', cameraId: c.id, on: true });
  }

  const syncCameras = () => {
    const ids = new Set(manager.list().map((c) => c.id));
    let changed = false;
    for (const c of manager.list()) if (!s.cams.has(c.id)) { addCamera(c); changed = true; }
    for (const [id, cam] of s.cams) if (!ids.has(id)) { cam.watcher.stop(); s.cams.delete(id); ev({ type: 'camera', cameraId: id, on: false }); changed = true; }
    return changed;
  };

  async function tick() {
    if (!s) return;
    if (syncCameras()) announce(); // a camera added or removed meanwhile: the screen lists them
    const free = await freeAfterRoom();
    if (!s) return; // switched off meanwhile
    noteDisk(free);
    if (free < MIN_FREE / 2) return void stop('DISK_LOW');
    if (now() - s.startedAt > (eventId ? EVENT_MAX_MS : MAX_MS)) return void stop('MAX_DURATION');
    if (phones() === 0) { s.noPhoneSince ??= now(); if (now() - s.noPhoneSince > NO_PHONE_MS) return void stop('NO_PHONE'); } else s.noPhoneSince = null;
    await writeActive();
    await flushEvents();
  }

  async function start({ id = `s-${now().toString(36)}`, startedAt = now(), resumed = false } = {}) {
    if (s) return info();
    const free = await freeAfterRoom();
    if (free < MIN_FREE / 2) { // said now, not 30 s later when nobody looks at the switch any more
      log('warn', 'session_refused', { why: 'DISK_LOW', freeGb: inGb(free) });
      stoppedWhy = 'DISK_LOW';
      announce();
      return info();
    }
    stoppedWhy = null;
    await mkdir(`${root}/${id}`, { recursive: true });
    s = { id, startedAt, cams: new Map(), warnings: new Set(), manual: [], open: new Map(), restEndsAt: undefined, queue: [], chain: Promise.resolve(), lowDisk: false, noPhoneSince: null };
    await writeFile(`${root}/${id}/meta.json`, JSON.stringify({ id, startedAt })).catch(() => {});
    ev({ type: resumed ? 'resume' : 'start' });
    syncCameras();
    s.timer = setInterval(() => tick().catch((e) => log('warn', 'session_tick_failed', { message: e.message })), TICK_MS);
    s.timer.unref();
    await writeActive();
    log('info', 'session_started', { id, resumed, cameras: [...s.cams.keys()], freeGb: inGb(free) });
    noteDisk(free);
    announce();
    return info();
  }

  async function stop(why = 'user') {
    const sess = s;
    if (!sess) return info();
    clearInterval(sess.timer);
    for (const [cameraId, cam] of sess.cams) { cam.watcher.stop(); for (const iv of cam.tracker.flush()) enqueueCut(cameraId, iv); }
    await sess.chain; // the last cuts finish before we say goodbye
    sess.queue.push(JSON.stringify({ t: now(), type: 'stop', why }));
    await flushEvents();
    await writeFile(`${root}/${sess.id}/meta.json`, JSON.stringify({ id: sess.id, startedAt: sess.startedAt, endedAt: now(), why })).catch(() => {});
    await rm(`${root}/active.json`, { force: true });
    s = null;
    onStop(why);
    stoppedWhy = why === 'user' ? null : why; // kept: the phone may be asleep now
    log(why === 'user' ? 'info' : 'warn', 'session_stopped', { id: sess.id, why, freeGb: inGb(await freeBytes()) });
    announce();
    return info();
  }

  /** At boot: a session that was running when the Pi lost power continues if it is fresh. */
  async function resume() {
    try {
      const a = JSON.parse(await readFile(`${root}/active.json`, 'utf8'));
      if (now() - a.lastBeat < RESUME_MS) return void (await start({ id: a.id, startedAt: a.startedAt, resumed: true }));
      await rm(`${root}/active.json`, { force: true });
    } catch { /* nothing to resume */ }
  }

  return {
    info, start, stop, resume, activeId: () => s?.id ?? null, watching: (cameraId) => !!s?.cams.has(cameraId),
    /** What each camera saw of people between two moments: [{cameraId, aspect, frames: [{t, p}]}]. */
    tracks: (fromMs, toMs) => [...(s?.cams ?? [])].map(([cameraId, { track }]) => ({ cameraId, aspect: track.aspect, frames: track.frames.filter((f) => f.t >= fromMs && f.t <= toMs) })).filter((t) => t.frames.length),
    noteEvent(id) { eventId = id ?? null; },
    noteSetInfo(i) { if (!s) return; s.restEndsAt = i?.restEndsAt; ev({ type: 'setInfo', info: i && { exercise: i.exercise, set: i.set, weight: i.weight, reps: i.reps, rpe: i.rpe, restEndsAt: i.restEndsAt } }); },
    shared,
    /** Somebody's phone spoke ({id, name}): two people = a shared platform. */
    notePerson(by) {
      if (!by) return;
      const before = shared();
      people.set(by.id, now());
      if (s && shared() !== before) announce();
    },
    noteManual(cameraId, phase, atMs = now(), { exact = false } = {}) {
      if (!s) return;
      if (phase === 'start') s.open.set(cameraId, atMs);
      else if (s.open.has(cameraId)) { s.manual = [...s.manual, { cameraId, from: s.open.get(cameraId), to: atMs, exact }].slice(-30); s.open.delete(cameraId); }
      ev({ type: phase === 'start' ? 'startSet' : 'stopSet', cameraId });
    },
  };
}

/** [{id, startedAt, endedAt?, sizeBytes, files:[{path, bytes}]}] newest first, for the phone / the person who wants the data. */
export async function listSessions(dataDir, activeId) {
  const { treeInfo } = await import('./cleanup.mjs');
  const root = `${dataDir}/sessions`, out = [];
  for (const id of await readdir(root).catch(() => [])) {
    if (!/^[a-z0-9-]+$/.test(id)) continue;
    const meta = JSON.parse(await readFile(`${root}/${id}/meta.json`, 'utf8').catch(() => '{}'));
    const files = [];
    for (const cam of await readdir(`${root}/${id}`).catch(() => [])) {
      for (const f of await readdir(`${root}/${id}/${cam}`).catch(() => [])) files.push(`${cam}/${f}`);
    }
    out.push({ id, startedAt: meta.startedAt ?? 0, ...(meta.endedAt && { endedAt: meta.endedAt }), active: id === activeId, sizeBytes: (await treeInfo(`${root}/${id}`)).size, files });
  }
  return out.sort((a, b) => b.startedAt - a.startedAt);
}
