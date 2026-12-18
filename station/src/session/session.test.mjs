import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createSessions, listSessions } from './session.mjs';

async function rig(extra = {}) {
  const dataDir = await mkdtemp(`${tmpdir()}/session-`);
  const clock = { t: 1_800_000_000_000 };
  const watchers = new Map(), cuts = [], sent = [];
  const sessions = createSessions({
    dataDir, now: () => clock.t, manager: { list: () => [{ id: 'side' }] }, broadcast: (m) => sent.push(m), source: (id) => `file-${id}`,
    watch: (o) => { watchers.set(o.cameraId, o); return { stop() { o.stopped = true; } }; },
    cut: async (d, cameraId, fromMs, toMs, meta) => { cuts.push({ cameraId, fromMs, toMs, meta }); return `clip-${cuts.length}`; },
    ...extra,
  });
  // one second of the camera: moves the clock to it
  const second = (cam, sec, e) => { clock.t = sec * 1000 + 500; watchers.get(cam).onSecond({ t: sec, e }); };
  const run = (cam, from, to, e) => { for (let t = from; t < to; t++) second(cam, t, e); };
  return { dataDir, clock, watchers, cuts, sent, sessions, second, run };
}
const T0 = 1_800_000_000;

test('a set becomes one clip with pads; the rest of the time stores nothing', async () => {
  const r = await rig();
  await r.sessions.start();
  r.run('side', T0, T0 + 60, 0.0005);       // rest
  r.run('side', T0 + 60, T0 + 80, 0.05);    // a set
  r.run('side', T0 + 80, T0 + 140, 0.0005); // rest again
  await r.sessions.stop();
  assert.equal(r.cuts.length, 1);
  assert.deepEqual([r.cuts[0].fromMs, r.cuts[0].toMs], [(T0 + 52) * 1000, (T0 + 87) * 1000]);
  assert.equal(r.cuts[0].meta.auto, true);
  assert.ok(r.sent.some((m) => m.type === 'autoClip' && m.clipId === 'clip-1'));
  assert.equal(r.watchers.get('side').stopped, true);
  const events = (await readFile(`${r.dataDir}/sessions/${r.cuts[0].meta.sessionId}/events.jsonl`, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(events.some((e) => e.type === 'clip' && e.clipId === 'clip-1'));
  assert.ok(events.some((e) => e.m !== undefined && e.cam === 'side'));
  assert.equal(events.at(-1).type, 'stop');
  await assert.rejects(access(`${r.dataDir}/sessions/active.json`));
});

test('stopping mid-set still saves that set (clamped to now)', async () => {
  const r = await rig();
  await r.sessions.start();
  r.run('side', T0, T0 + 15, 0.05);
  await r.sessions.stop();
  assert.equal(r.cuts.length, 1);
  assert.ok(r.cuts[0].toMs <= r.clock.t);
});

test('a set the phone recorded by hand is not cut twice', async () => {
  const r = await rig();
  await r.sessions.start();
  r.run('side', T0, T0 + 5, 0.0005);
  r.clock.t = (T0 + 5) * 1000; r.sessions.noteManual('side', 'start');
  r.run('side', T0 + 5, T0 + 25, 0.05);
  r.clock.t = (T0 + 26) * 1000; r.sessions.noteManual('side', 'stop');
  r.run('side', T0 + 26, T0 + 80, 0.0005);
  await r.sessions.stop();
  assert.equal(r.cuts.length, 0);
});

test('rest almost over: a weak movement that would be ignored starts a clip', async () => {
  const quiet = await rig(); await quiet.sessions.start();
  quiet.run('side', T0, T0 + 20, 0.0025); await quiet.sessions.stop();
  assert.equal(quiet.cuts.length, 0);
  const r = await rig(); await r.sessions.start();
  r.sessions.noteSetInfo({ exercise: 'Bench', restEndsAt: T0 * 1000 + 10_000 });
  r.run('side', T0, T0 + 20, 0.0025); await r.sessions.stop();
  assert.equal(r.cuts.length, 1);
});

test('a failing cut is logged in the events and does not stop the session', async () => {
  const r = await rig({ cut: async () => { throw Object.assign(new Error('x'), { code: 'NO_FOOTAGE' }); } });
  await r.sessions.start();
  r.run('side', T0, T0 + 20, 0.05); r.run('side', T0 + 20, T0 + 60, 0.0005);
  await r.sessions.stop();
  const id = r.sent.find((m) => m.type === 'session' && m.on).id;
  assert.match(await readFile(`${r.dataDir}/sessions/${id}/events.jsonl`, 'utf8'), /"type":"cutFailed"/);
});

test('start is idempotent, listSessions shows it, and a fresh active.json resumes after a reboot', async () => {
  const r = await rig();
  const a = await r.sessions.start();
  assert.equal((await r.sessions.start()).id, a.id);
  assert.equal((await listSessions(r.dataDir, a.id))[0].active, true);
  // power loss: nobody called stop
  await mkdir(`${r.dataDir}/sessions`, { recursive: true });
  const again = createSessions({ dataDir: r.dataDir, now: () => r.clock.t + 60_000, manager: { list: () => [] }, watch: () => ({ stop() {} }) });
  await again.resume();
  assert.equal(again.info().id, a.id);
  await again.stop();
  const stale = createSessions({ dataDir: r.dataDir, now: () => r.clock.t + 3_600_000, manager: { list: () => [] }, watch: () => ({ stop() {} }) });
  await writeFile(`${r.dataDir}/sessions/active.json`, JSON.stringify({ id: 'old', startedAt: 1, lastBeat: r.clock.t }));
  await stale.resume();
  assert.equal(stale.info().on, false);
});

test('the picked cameras are the only ones watched, and the pick is remembered for the next session', async () => {
  const manager = { list: () => [{ id: 'front' }, { id: 'rack' }, { id: 'work' }] };
  const r = await rig({ manager });
  await r.sessions.pick(['rack', 'work']);
  await r.sessions.start();
  assert.deepEqual(r.sessions.info().cameras, ['rack', 'work']);
  assert.equal(r.sessions.watching('front'), false);
  await r.sessions.pick(['front']);                       // changed while running: applies at once
  assert.deepEqual(r.sessions.info().cameras, ['front']);
  await r.sessions.stop();
  const again = createSessions({ dataDir: r.dataDir, manager, watch: () => ({ stop() {} }) });
  await again.start();                                    // a new run (another phone, a reboot) reads the file
  assert.deepEqual(again.info().cameras, ['front']);
  assert.deepEqual(again.info().selected, ['front']);
  await again.stop();
});
