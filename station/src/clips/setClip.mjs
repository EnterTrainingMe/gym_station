import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { clipPath, cutFrom, deleteClip } from './clips.mjs';
import { saveSample } from './selections.mjs';
import { pipeFrames } from '../analysis/frames.mjs';
import { log } from '../logging/log.mjs';

const MIN_S = 15;
const KEEP_MIN_S = 60, LEAD_S = 20; // kept whole for a hand selection: rather too much than too little
const MAX_S = 150;  // the ring buffer holds 180 s: the rest is for the time the search takes
const PAD_MS = 2000; // around the reps found (the cut adds its own pre-roll before)
const POSE_FPS = 5;  // enough to see a rep, half the work
const TIMEOUT_MS = 90_000; // later than a rest: of no use

const PYTHON = process.env.POSE_PYTHON ?? '/opt/pose/bin/python', POSE_SCRIPT = process.env.POSE_SCRIPT ?? '/app/ml/station_pose.py';
const ENGINE = process.env.ENGINE_BIN ?? '/app/vbt/station_engine';

/** Where the set of about [reps] reps is in [file]: {startMs, endMs, reps} in the video (nulls when not found), with the `input` the set finder read. Skeleton only, then the phone's set finder. */
export async function findSet(file, reps, { signal = AbortSignal.timeout(TIMEOUT_MS) } = {}) {
  let aspect = 0;
  const pose = await pipeFrames(file, { side: 480, fps: POSE_FPS, channels: 3, signal,
    worker: (w, h) => { aspect = w / h; return spawn('nice', ['-n', '10', PYTHON, POSE_SCRIPT, '--width', `${w}`, '--height', `${h}`, '--out', '-', '--model', process.env.POSE_MODEL ?? 'lightning', '--threads', '3'],
      { env: { ...process.env, MOVENET_DIR: process.env.MOVENET_DIR ?? '/app/ml/models' }, signal }); } });
  const frames = pose.out.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((f) => f.p);
  const input = { type: 'range', aspect, durationMs: Math.round(pose.lastMs), ...(reps && { reps }), frames };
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
 * Sends {type:'setClip', cameraId, key, clipId, reps (found), startMs?, endMs?} or {type:'setClip', cameraId, key, code}.
 */
export function createSetClips({ dataDir, manager, broadcast, onClip = () => {}, onCut = () => {}, cut = cutFrom(manager), find = findSet, drop = deleteClip, startOf = videoStartOf, propose = proposeRange, sample = saveSample, now = Date.now }) {
  let chain = Promise.resolve(); // one at a time: the Pi has one set of hands

  async function run({ cameraId, key, sinceMs, reps, keep }, toMs) {
    const askedS = sinceMs / 1000 || MAX_S;
    const fromMs = toMs - Math.min(MAX_S, keep ? Math.max(KEEP_MIN_S, askedS + LEAD_S) : Math.max(MIN_S, askedS)) * 1000;
    const release = manager.ring?.(cameraId)?.hold(fromMs - 10_000) ?? (() => {});
    const meta = { auto: true, set: { key } };
    try {
      onCut(cameraId, fromMs, toMs); // the session must not cut the same moment again
      const whole = await cut(dataDir, cameraId, fromMs, toMs, meta);
      let found = null;
      try { found = await find(clipPath(dataDir, whole), reps); } catch (e) { log('warn', 'set_search_failed', { cameraId, message: e.message }); }
      let clipId = whole, range;
      const hit = found?.startMs !== undefined;
      if (keep) {
        if (hit) {
          range = { startMs: Math.max(0, found.startMs - PAD_MS), endMs: found.endMs + PAD_MS };
          await propose(dataDir, whole, range);
        }
        if (found?.input) await sample(dataDir, whole, { ...found.input, suggested: range ?? null, found: found.reps ?? 0 }).catch((e) => log('warn', 'set_sample_failed', { message: e.message }));
      } else if (hit) {
        const zero = await startOf(dataDir, whole);
        clipId = await cut(dataDir, cameraId, zero + found.startMs - PAD_MS, Math.min(toMs, zero + found.endMs + PAD_MS), meta);
        await drop(dataDir, whole);
      }
      log('info', 'set_clip', { cameraId, asked: reps, found: found?.reps ?? 0, tookMs: now() - toMs });
      broadcast({ type: 'setClip', cameraId, key, clipId, reps: found?.reps ?? 0, ...range });
      if (!keep) onClip(clipId); // a whole stretch is too long to measure here: the phone measures what is selected
    } catch (e) {
      const code = e.code && typeof e.code === 'string' ? e.code : 'UNKNOWN';
      log('warn', 'set_clip_failed', { cameraId, code, message: e.message });
      broadcast({ type: 'setClip', cameraId, key, code });
    } finally { release(); }
  }

  /** {cameraId, key, sinceMs (how long ago the set may have begun), reps?}. Resolves when answered; never throws. */
  return (msg) => {
    const toMs = now(), key = String(msg.key ?? '').slice(0, 40);
    const reps = Number.isInteger(msg.reps) && msg.reps > 0 && msg.reps <= 100 ? msg.reps : undefined;
    chain = chain.then(() => run({ cameraId: msg.cameraId, key, sinceMs: Number(msg.sinceMs), reps, keep: msg.keep === true }, toMs));
    return chain;
  };
}

async function proposeRange(dataDir, id, suggested) {
  const file = `${dataDir}/clips/${id}.json`;
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), suggested }));
}

async function videoStartOf(dataDir, id) {
  return JSON.parse(await readFile(`${dataDir}/clips/${id}.json`, 'utf8')).videoStartMs;
}
