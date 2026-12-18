import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { createLiveCoach, liftOf, cueFor } from './coach.mjs';

/** A fake engine: counts a rep every 3 frames and says its phases, like the Dart one would. */
function rig(settings) {
  const sent = [], said = [], procs = [];
  const spawn = () => {
    const p = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() { this.killed = true; }, fed: [] });
    p.stdin.on('data', (d) => d.toString().trim().split('\n').forEach((l) => p.fed.push(JSON.parse(l))));
    procs.push(p);
    return p;
  };
  return mkdtemp(`${tmpdir()}/live-`).then(async (dataDir) => {
    const coach = await createLiveCoach({ dataDir, spawn, broadcast: (m) => sent.push(m), say: async (t, l) => said.push([t, l]) });
    if (settings) await coach.update(settings);
    return { coach, sent, said, procs };
  });
}
const tick = () => new Promise((r) => setImmediate(r));

test('exercise names map to the three counted lifts', () => {
  assert.equal(liftOf('Barbell Bench Press'), 'bench');
  assert.equal(liftOf('Squat'), 'squat');
  assert.equal(liftOf('Bodyweight squat'), 'squat');
  assert.equal(liftOf('Soulevé de terre'), 'deadlift');
  assert.equal(liftOf('Biceps curl'), null);
});

test('nothing runs without a lift (auto, no workout), and the workout picks it', async () => {
  const { coach, procs } = await rig();
  coach.feed('cam', { t: 1, p: [0] }, 1.7);
  assert.equal(procs.length, 0);
  coach.noteSetInfo({ exercise: 'Bench press', set: 1 });
  coach.feed('cam', { t: 1, p: [0] }, 1.7);
  assert.equal(procs.length, 1);
  assert.deepEqual(procs[0].fed[0], { type: 'start', lift: 'bench', aspect: 1.7 });
});

test('reps and phases are broadcast; one generic cue per set, after the 2nd rep; a new set resets', async () => {
  const { coach, sent, said, procs } = await rig({ lift: 'squat' });
  coach.feed('cam', { t: 1, p: [0] }, 1.7);
  const out = procs[0].stdout;
  out.write('{"type":"armed","t":1}\n{"type":"phase","phase":"down","reps":0}\n{"type":"rep","reps":1}\n');
  await tick();
  assert.deepEqual(sent.at(-1), { type: 'live', cameraId: 'cam', lift: 'squat', reps: 1, phase: 'down', armed: true });
  assert.equal(said.length, 0);
  out.write('{"type":"rep","reps":2}\n{"type":"rep","reps":3}\n');
  await tick();
  assert.deepEqual(said, [[cueFor({ lift: 'squat' }), 'en']]);
  coach.noteSetInfo({ exercise: 'Squat', set: 2 });
  assert.deepEqual(sent.at(-1), { type: 'live', cameraId: 'cam', lift: 'squat', reps: 0, phase: 'ready', armed: false });
  assert.equal(procs[0].fed.filter((m) => m.type === 'start').length, 2);
});

test('the cue can be switched off, and a changed lift restarts the engine', async () => {
  const { coach, said, procs } = await rig({ lift: 'bench', cue: false });
  coach.feed('cam', { t: 1, p: [0] }, 1);
  procs[0].stdout.write('{"type":"rep","reps":2}\n');
  await tick();
  assert.equal(said.length, 0);
  await coach.update({ lift: 'squat' });
  assert.equal(procs[0].killed, true);
  coach.feed('cam', { t: 2, p: [0] }, 1);
  assert.equal(procs[1].fed[0].lift, 'squat');
});
