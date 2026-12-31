import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { clipPath, cutFrom, deleteClip, describeClip } from './clips.mjs';
import { cleanBy } from '../screen/screen.mjs';
import { saveSample } from './selections.mjs';
import { pipeFrames } from '../analysis/frames.mjs';
import { StationError } from '../errors/errors.mjs';
import { log } from '../logging/log.mjs';

const MIN_S = 15;
const KEEP_MIN_S = 60, LEAD_S = 20; // kept whole for a hand selection: rather too much than too little
const MAX_S = 150;  // the ring buffer holds 180 s
const PAD_MS = 2000; // around the reps found (the cut adds its own pre-roll before)
const POSE_FPS = 5;  // enough to see a rep, half the work
const TIMEOUT_MS = 5 * 60_000; // nobody waits for it: it is read in the recordings, after the set or after the workout

const PYTHON = process.env.POSE_PYTHON ?? '/opt/pose/bin/python', POSE_SCRIPT = process.env.POSE_SCRIPT ?? '/app/ml/station_pose.py';
const ENGINE = process.env.ENGINE_BIN ?? '/app/vbt/station_engine';

/** Where the set of about [reps] reps is in [file]: {startMs, endMs, reps} in the video (nulls when not found), with the `input` the set finder read. Skeleton only, then the phone's set finder. */
export async function findSet(file, reps, { signal = AbortSignal.timeout(TIMEOUT_MS) } = {}) {
  let aspect = 0;
  const pose = await pipeFrames(file, { side: 480, fps: POSE_FPS, channels: 3, signal,
    worker: (w, h) => { aspect = w / h; return spawn('nice', ['-n', '10', PYTHON, POSE_SCRIPT, '--width', `${w}`, '--height', `${h}`, '--out', '-', '--model', process.env.POSE_MODEL ?? 'lightning', '--threads', '3'],
      { env: { ...process.env, MOVENET_DIR: process.env.MOVENET_DIR ?? '/app/ml/models' }, signal }); } });
  const frames = pose.out.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((f) => f.p);
  return findInTrack({ type: 'range', aspect, durationMs: Math.round(pose.lastMs), ...(reps && { reps }), frames }, { signal });
}

/** The same from keypoints already there: [input] = the engine's `range` message. Same answer, in the time of [input]. */
export async function findInTrack(input, { signal = AbortSignal.timeout(TIMEOUT_MS) } = {}) {
  const range = await new Promise((ok, fail) => {
    const engine = spawn(ENGINE, [], { stdio: ['pipe', 'pipe', 'ignore'], signal });
    let out = '';
    engine.stdout.on('data', (d) => { out += d; });
    engine.stdin.on('error', () => {});
    engine.on('error', fail);
    engine.on('close', () => { try { ok(JSON.parse(out.trim())); } catch (e) { fail(new Error(`engine said: ${out.slice(0, 200) || e.message}`)); } });
    engine.stdin.end(`${JSON.stringify(input)}\n`);
  });
  return Number.isFinite(range.startMs) ? { startMs: range.startMs, endMs: range.endMs, reps: range.reps, input } : { input };
}

/**
 * The phone says a set is done: the clip of that set, without anyone pressing Record. The footage since the set began is cut,
 * the reps are looked for, and only that part is kept (the whole stretch when nothing is found, to trim by hand).
 * With `keep` the athlete selects by hand: nothing is cut away, the set found is only proposed (startMs/endMs).
 * The phone does not know which camera sees the athlete: with a session on, the one where the reps are in its keypoints is taken ([tracks]).
 * The other cameras on the screen ([cameraIds]) are kept too, whole, with the same moment proposed: every angle shown is recorded.
 * What cannot be the set is left out, so that the phone gets it sooner: before 30 s ahead of the end of the rest ([earliestStart]),
 * and on each camera the time before anybody is in the picture. A camera that saw nobody gives no clip.
 * Which set it is (`set`: {key, label, reps, found}) stays with the clip, so it can be linked long after the set.
 * Sends {type:'setClip', cameraId, key, clipId, reps (found), startMs?, endMs?} or {type:'setClip', cameraId, key, code}.
 */
export function createSetClips({ dataDir, manager, broadcast, onClip = () => {}, onCut = () => {}, tracks = () => [], earliestStart = () => null, shared = () => false, cut = cutFrom(manager), find = findSet, findIn = findInTrack, drop = deleteClip, startOf = videoStartOf, describe = describeClip, sample = saveSample, now = Date.now }) {
  let taken = []; // [{cameraId, by, fromMs, toMs}]: sets already found, so that the next lifter is not given them
  let chain = Promise.resolve(); // one search at a time: the Pi has one set of hands

  /** The camera whose keypoints ([seen]) hold the set, and where: {cameraId, miss, found} (times from [fromMs]). Null = seen by none. */
  async function seenBy(seen, asked, fromMs, toMs, reps, by) {
    let best = null;
    for (const { cameraId, aspect, frames: all } of seen) {
      const others = taken.filter((x) => x.cameraId === cameraId && by && x.by.id !== by.id);
      const frames = others.length ? all.filter((f) => !others.some((x) => f.t >= x.fromMs && f.t <= x.toMs)) : all;
      const input = { type: 'range', aspect, durationMs: toMs - fromMs, ...(reps && { reps }), frames: frames.map((f) => ({ ...f, t: f.t - fromMs })) };
      const found = await findIn(input).catch((e) => { log('warn', 'set_search_failed', { cameraId, message: e.message }); return null; });
      if (found?.startMs === undefined) continue;
      const miss = reps ? Math.abs(found.reps - reps) : -found.reps;
      if (!best || miss < best.miss || (miss === best.miss && cameraId === asked)) best = { cameraId, miss, found };
    }
    return best;
  }

  const shifted = (found, ms) => ({ ...found, startMs: Math.max(0, found.startMs + ms), endMs: found.endMs + ms, input: { ...found.input, durationMs: found.input.durationMs + ms, frames: found.input.frames.map((f) => ({ ...f, t: f.t + ms })) } });

  function run({ cameraId: asked, cameraIds, key, label, sinceMs, reps, keep, by }, toMs) {
    const askedS = sinceMs / 1000 || MAX_S;
    const fromMs = Math.max(toMs - Math.min(MAX_S, keep ? Math.max(KEEP_MIN_S, askedS + LEAD_S) : Math.max(MIN_S, askedS)) * 1000, earliestStart(by, toMs) ?? 0);
    const views = tracks(fromMs, toMs);
    /** Where the clip of that camera begins; [toMs] = it saw nobody. A camera the session does not watch: not known, all of it. */
    const startOn = (c) => views.find((v) => v.cameraId === c)?.emptyUntilMs ?? fromMs;
    const set = { key, ...(label && { label }), ...(reps && { reps }), ...(by && { by }) };
    let cameraId = asked, release = () => {}, seen = null, angles = [];
    const cutAngle = async (c) => {
      try {
        const id = await cut(dataDir, c, startOn(c), toMs, { auto: true, set });
        if (!shared()) onCut(c, fromMs, toMs);
        broadcast({ type: 'autoClip', cameraId: c, clipId: id });
        return id;
      } catch (e) { log('warn', 'set_angle_failed', { cameraId: c, code: e.code, message: e.message }); return null; } // one camera off: the others stay
    };
    /** [range] = where the set is, epoch ms; undefined = not found. */
    const describeAngles = async (told, range) => {
      for (const id of await Promise.all(angles)) {
        if (!id) continue;
        try {
          const zero = range && await startOf(dataDir, id);
          await describe(dataDir, id, { set: told, ...(range && { suggested: { startMs: Math.max(0, range.fromMs - zero), endMs: range.toMs - zero } }) });
        } catch (e) { log('warn', 'set_angle_failed', { clipId: id, message: e.message }); } // deleted meanwhile
      }
    };
    // Cut at once, whatever the searches still waiting: the footage does not stay in the ring for long.
    const cutting = (async () => {
      seen = await seenBy(views.filter((v) => startOn(v.cameraId) < toMs), asked, fromMs, toMs, reps, by);
      cameraId = seen?.cameraId ?? [asked, ...cameraIds].find((c) => startOn(c) < toMs);
      if (!cameraId) { cameraId = asked; throw new StationError('NO_FOOTAGE', 'nobody in front of the cameras'); }
      release = manager.ring?.(cameraId)?.hold(fromMs - 10_000) ?? release;
      if (seen && by) taken = [...taken, { cameraId, by, fromMs: fromMs + seen.found.startMs, toMs: fromMs + seen.found.endMs }].slice(-20);
      // The session must not cut the same moment again. On a shared platform the stretch may also hold somebody else's set: only the set found is covered.
      if (!shared()) onCut(cameraId, fromMs, toMs);
      else if (seen) onCut(cameraId, fromMs + seen.found.startMs, fromMs + seen.found.endMs, { exact: true });
      const main = cut(dataDir, cameraId, startOn(cameraId), toMs, { auto: true, set });
      angles = cameraIds.filter((c) => c !== cameraId && startOn(c) < toMs).map(cutAngle);
      const id = await main;
      if (keep) broadcast({ type: 'autoClip', cameraId, clipId: id }); // it can be watched now, the search goes on
      return id;
    })();
    cutting.catch(() => {}); // answered in its turn, below
    return async () => {
      try {
        const whole = await cutting;
        let found = null;
        if (seen) found = shifted(seen.found, fromMs - await startOf(dataDir, whole));
        if (!found || (reps && seen.miss > 0)) { // the session's keypoints miss frames when the Pi is busy: the video is read
          try {
            const read = await find(clipPath(dataDir, whole), reps);
            if (!found || (read?.startMs !== undefined && Math.abs(read.reps - reps) <= seen.miss)) found = read;
          } catch (e) { log('warn', 'set_search_failed', { cameraId, message: e.message }); }
        }
        let clipId = whole, range;
        const hit = found?.startMs !== undefined, told = { ...set, found: found?.reps ?? 0 };
        if (angles.length) {
          const zero = hit && await startOf(dataDir, whole);
          await describeAngles(told, hit ? { fromMs: zero + found.startMs - PAD_MS, toMs: zero + found.endMs + PAD_MS } : undefined);
        }
        if (keep) {
          if (hit) range = { startMs: Math.max(0, found.startMs - PAD_MS), endMs: found.endMs + PAD_MS };
          await describe(dataDir, whole, { set: told, ...(range && { suggested: range }) });
          if (found?.input) await sample(dataDir, whole, { ...found.input, suggested: range ?? null, found: found.reps ?? 0 }).catch((e) => log('warn', 'set_sample_failed', { message: e.message }));
        } else if (hit) {
          const zero = await startOf(dataDir, whole);
          clipId = await cut(dataDir, cameraId, zero + found.startMs - PAD_MS, Math.min(toMs, zero + found.endMs + PAD_MS), { auto: true, set: told });
          await drop(dataDir, whole);
        } else await describe(dataDir, whole, { set: told });
        log('info', 'set_clip', { cameraId, ...(cameraId !== asked && { askedCamera: asked }), asked: reps, found: told.found, tookMs: now() - toMs });
        broadcast({ type: 'setClip', cameraId, key, clipId, reps: told.found, ...range });
        if (!keep) onClip(clipId); // a whole stretch is too long to measure here: the phone measures what is selected
      } catch (e) {
        const code = e.code && typeof e.code === 'string' ? e.code : 'UNKNOWN';
        log('warn', 'set_clip_failed', { cameraId, code, message: e.message });
        await describeAngles({ ...set, found: 0 });
        broadcast({ type: 'setClip', cameraId, key, code });
      } finally { release(); }
    };
  }

  /** {cameraId, key, label?, sinceMs (how long ago the set may have begun), reps?}. Resolves when answered; never throws. */
  return (msg) => {
    const toMs = now(), key = String(msg.key ?? '').slice(0, 40);
    const label = typeof msg.label === 'string' ? msg.label.trim().slice(0, 80) : '';
    const reps = Number.isInteger(msg.reps) && msg.reps > 0 && msg.reps <= 100 ? msg.reps : undefined;
    const search = run({ cameraId: msg.cameraId, cameraIds: msg.cameraIds ?? [], key, label, sinceMs: Number(msg.sinceMs), reps, keep: msg.keep === true, by: cleanBy(msg.by) }, toMs);
    chain = chain.then(search);
    return chain;
  };
}

async function videoStartOf(dataDir, id) {
  return JSON.parse(await readFile(`${dataDir}/clips/${id}.json`, 'utf8')).videoStartMs;
}
