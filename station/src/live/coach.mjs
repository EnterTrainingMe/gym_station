import { spawn as nodeSpawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFile, writeFile } from 'node:fs/promises';
import { log } from '../logging/log.mjs';

export const LIFTS = ['bench', 'squat', 'deadlift'];
const LIFT_NAMES = [
  ['bench', /\b(bench|développé couché|developpe couche|chest press|wyciskanie leżąc)\b/i],
  ['deadlift', /\b(deadlift|soulevé de terre|souleve de terre|rdl|martwy ciąg)\b/i],
  ['squat', /\b(squat|front squat|goblet|przysiad)\b/i],
];
/** The lift an exercise name is, or null (the live counter knows the big three; the others are not counted). */
export const liftOf = (exercise) => LIFT_NAMES.find(([, re]) => re.test(String(exercise ?? '')))?.[0] ?? null;

/** One generic line per lift, said once per set. Later: chosen from what the last reps showed (see [cueFor]). */
const CUES = {
  squat: { en: 'Chest up, knees out.', fr: 'Poitrine haute, genoux vers l’extérieur.' },
  bench: { en: 'Shoulder blades tight, control the bar down.', fr: 'Omoplates serrées, contrôle la descente.' },
  deadlift: { en: 'Back flat, push the floor away.', fr: 'Dos plat, pousse le sol.' },
};
export const cueFor = ({ lift, lang = 'en' }) => (CUES[lift]?.[lang] ?? CUES[lift]?.en) ?? null;
const CUE_AFTER_REP = 2;

const clean = (s) => ({ lift: s?.lift === 'off' || LIFTS.includes(s?.lift) ? s.lift : 'auto', cue: s?.cue !== false });

/**
 * The live rep counter: keypoints of each camera (from the pose worker) go to the phone's own rep engine (vbt/station_engine,
 * the same code as the app's live coach), which answers `armed`, `rep` and `phase`. Everything is broadcast as
 * {type:'live', cameraId, lift, reps, phase, armed} for the screen and the phones.
 * Which lift: the exercise of the workout in progress (setInfo), or the one the person picked on the phone.
 */
export async function createLiveCoach({ dataDir, binary = process.env.ENGINE_BIN ?? '/app/vbt/station_engine', broadcast = () => {}, say = async () => {}, spawn = nodeSpawn }) {
  const file = `${dataDir}/live-coach.json`;
  let settings = clean(await readFile(file, 'utf8').then(JSON.parse, () => null));
  let exercise = null, set = null, lang = 'en';
  const cams = new Map(); // cameraId -> {proc, lift, reps, phase, armed, said}

  const lift = () => (settings.lift === 'off' ? null : settings.lift === 'auto' ? liftOf(exercise) : settings.lift);
  const state = (c, cameraId) => ({ type: 'live', cameraId, lift: c.lift, reps: c.reps, phase: c.phase, armed: c.armed });

  function open(cameraId, wanted, aspect) {
    const proc = spawn(binary, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    const c = { proc, lift: wanted, aspect, reps: 0, phase: 'ready', armed: false, said: false, dead: false };
    proc.on('error', (e) => { c.dead = true; log('warn', 'live_engine_unavailable', { message: e.message }); });
    proc.on('exit', () => { c.dead = true; if (cams.get(cameraId) === c) cams.delete(cameraId); });
    proc.stdin.on('error', () => {});
    createInterface({ input: proc.stdout }).on('line', (line) => {
      let e; try { e = JSON.parse(line); } catch { return; }
      if (e.type === 'armed') c.armed = true;
      else if (e.type === 'rep') {
        c.reps = e.reps;
        log('info', 'live_rep', { cameraId, lift: c.lift, reps: c.reps });
        if (settings.cue && !c.said && c.reps >= CUE_AFTER_REP) { c.said = true; const text = cueFor({ lift: c.lift, lang }); if (text) say(text, lang).catch(() => {}); }
      } else if (e.type === 'phase') c.phase = e.phase;
      else return;
      broadcast(state(c, cameraId));
    });
    start(c);
    cams.set(cameraId, c);
    return c;
  }
  const start = (c) => c.proc.stdin.write(JSON.stringify({ type: 'start', lift: c.lift, aspect: c.aspect }) + '\n');

  /** Back to zero (a new set, another exercise): the engine waits for the start posture again. */
  function reset() {
    for (const [cameraId, c] of cams) {
      c.reps = 0; c.phase = 'ready'; c.armed = false; c.said = false;
      if (c.lift !== lift()) { c.proc.kill(); cams.delete(cameraId); } else start(c);
      broadcast(state(c, cameraId));
    }
  }

  return {
    get: () => settings,
    async update(patch) {
      settings = clean({ ...settings, ...patch });
      await writeFile(file, JSON.stringify(settings));
      reset();
      return settings;
    },
    /** The workout's current set: a new set or exercise restarts the count. */
    noteSetInfo(info) {
      const ex = info?.exercise ?? null, n = info?.set ?? null;
      if (info?.lang) lang = info.lang === 'fr' ? 'fr' : 'en';
      if (ex === exercise && n === set) return;
      exercise = ex; set = n;
      reset();
    },
    feed(cameraId, frame, aspect) {
      const wanted = lift();
      if (!wanted || !frame?.p) return;
      let c = cams.get(cameraId);
      if (c && c.lift !== wanted) { c.proc.kill(); cams.delete(cameraId); c = null; }
      c ??= open(cameraId, wanted, aspect);
      if (!c.dead) c.proc.stdin.write(JSON.stringify(frame) + '\n');
    },
    stop() { for (const c of cams.values()) c.proc.kill(); cams.clear(); },
    snapshot: () => [...cams].map(([id, c]) => state(c, id)),
  };
}
