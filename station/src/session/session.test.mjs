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

test('a full card: the session does not start and says why, until there is room', async () => {
  const GB = 1024 ** 3;
  let free = 0.9 * GB;
  const r = await rig({ free: async () => free });
  assert.deepEqual(await r.sessions.start(), { on: false, reason: 'DISK_LOW' });
  assert.deepEqual(r.sent.at(-1), { type: 'session', on: false, reason: 'DISK_LOW' });
  assert.equal(r.watchers.size, 0);
  assert.equal(r.sessions.info().reason, 'DISK_LOW'); // a phone that connects later learns it too

  free = 1.5 * GB; // runs, without the automatic clips: said from the start
  assert.deepEqual((await r.sessions.start()).warnings, ['DISK_LOW']);
  await r.sessions.stop();
  assert.deepEqual(r.sessions.info(), { on: false });
});

test('a full card: the archive makes room first', async () => {
  const GB = 1024 ** 3;
  let free = 0.9 * GB;
  const r = await rig({ free: async () => free, makeRoom: async (bytes) => { free += bytes; return bytes; } });
  const info = await r.sessions.start();
  assert.equal(info.on, true);
  assert.equal(info.warnings, undefined);
  await r.sessions.stop();
});

test('every camera is watched, also one added or removed while the session runs', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const list = [{ id: 'front' }];
  const r = await rig({ manager: { list: () => list } });
  await r.sessions.start();
  list.push({ id: 'rack' });
  list.shift();
  t.mock.timers.tick(30_000);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(r.sessions.info().cameras, ['rack']);
  assert.equal(r.watchers.get('front').stopped, true);
  await r.sessions.stop();
});

test('two people in the session make it a shared platform, until one is not heard of for two hours', async () => {
  const r = await rig(); await r.sessions.start();
  r.sessions.notePerson({ id: 1 }); r.sessions.notePerson({ id: 1 }); r.sessions.notePerson(undefined);
  assert.equal(r.sessions.info().shared, undefined);
  r.sessions.notePerson({ id: 2 });
  assert.equal(r.sent.at(-1).shared, true);
  r.clock.t += 3 * 3600e3; r.sessions.notePerson({ id: 1 });
  assert.equal(r.sessions.info().shared, undefined);
  await r.sessions.stop();
});

test('an exact set covers only what lies inside it', async () => {
  const count = async (from, to) => {
    const r = await rig(); await r.sessions.start();
    r.sessions.noteManual('side', 'start', from * 1000); r.sessions.noteManual('side', 'stop', to * 1000, { exact: true });
    r.run('side', T0, T0 + 5, 0.0005); r.run('side', T0 + 5, T0 + 45, 0.05); r.run('side', T0 + 45, T0 + 100, 0.0005);
    await r.sessions.stop();
    return r.cuts.length;
  };
  assert.equal(await count(T0 + 5, T0 + 45), 0);  // the same set
  assert.equal(await count(T0 + 45, T0 + 60), 1); // the neighbour's: overlaps by the slack only
});

test('the end of the session is told (the public page ends with it)', async () => {
  const why = [];
  const r = await rig({ onStop: (w) => why.push(w) });
  await r.sessions.start(); await r.sessions.stop('NO_PHONE');
  assert.deepEqual(why, ['NO_PHONE']);
});

test('only the cameras on the screen are recorded; one taken off it mid-set keeps what it saw', async () => {
  let shown = ['side'];
  const r = await rig({ manager: { list: () => [{ id: 'side' }, { id: 'rack' }] }, onScreen: () => shown });
  await r.sessions.start();
  assert.deepEqual([...r.watchers.keys()], ['side']);
  r.run('side', T0, T0 + 20, 0.05);
  shown = ['rack']; r.sessions.screenChanged();
  assert.deepEqual(r.sessions.info().cameras, ['rack']);
  assert.equal(r.watchers.get('side').stopped, true);
  await r.sessions.stop();
  assert.deepEqual(r.cuts.map((c) => c.cameraId), ['side']);
});

test('movement with nobody in the picture, or in the middle of the rest, gives no clip', async () => {
  const look = (r, from, to, p) => { for (let t = from; t < to; t += 0.5) r.watchers.get('side').onKeypoints({ t: t * 1000, p }, 1.8); };
  const empty = await rig(); await empty.sessions.start();
  look(empty, T0 - 10, T0 + 40, null);
  empty.run('side', T0, T0 + 20, 0.05); empty.run('side', T0 + 20, T0 + 60, 0.0005);
  await empty.sessions.stop();
  assert.equal(empty.cuts.length, 0);

  const late = await rig(); await late.sessions.start();
  look(late, T0 - 10, T0 + 10, null); look(late, T0 + 10, T0 + 40, []);
  late.run('side', T0, T0 + 20, 0.05); late.run('side', T0 + 20, T0 + 60, 0.0005);
  await late.sessions.stop();
  assert.equal(late.cuts[0].fromMs, T0 * 1000 + 9_500);

  const rest = await rig(); rest.clock.t = (T0 - 20) * 1000; await rest.sessions.start();
  rest.sessions.noteSetInfo({ exercise: 'Bench', restEndsAt: (T0 + 200) * 1000 });
  rest.run('side', T0, T0 + 20, 0.05); rest.run('side', T0 + 20, T0 + 60, 0.0005);
  await rest.sessions.stop();
  assert.equal(rest.cuts.length, 0);
});
