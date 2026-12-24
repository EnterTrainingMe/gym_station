import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBroadcast } from './broadcast.mjs';

const target = (name) => ({ uploadUrl: `https://acct.r2.cloudflarestorage.com/etm-videos/live/${name}?X-Amz-Signature=secret`, headers: { 'Cache-Control': 'no-store' } });
const targets = () => ({ playlist: target('index.m3u8'), state: target('state.json'), segments: Array.from({ length: 30 }, (_, i) => target(`s${String(i).padStart(2, '0')}.ts`)) });

function rig({ gate } = {}) {
  const clock = { t: 1_800_000_000_000 }, puts = [], told = [];
  const live = createBroadcast({ now: () => clock.t, gapMs: 0, read: async (p) => `bytes of ${p}`, broadcast: (m) => told.push(m),
    put: async ({ url }, body) => { const name = url.pathname.split('/').at(-1); if (name.endsWith('.ts')) await gate?.(); puts.push({ name, body }); } });
  let seq = 0;
  const offer = (cameraId = 'gym', startMs = clock.t) => { live.offer(cameraId, `f${seq}`, { seq: seq++, run: 0, startMs, durS: 2 }); clock.t += 2000; };
  const last = (name) => puts.filter((p) => p.name === name).at(-1)?.body;
  return { live, clock, puts, told, offer, last, state: () => JSON.parse(last('state.json')), files: () => puts.filter((p) => p.name.endsWith('.ts')) };
}
const go = (r, by = { id: 6, name: 'Jo' }) => r.live.start({ cameraId: 'gym', by, watchUrl: 'https://live.example.fr', targets: targets() });

test('nothing leaves before going live, nor from another camera', async () => {
  const r = rig();
  r.offer(); assert.equal(r.puts.length, 0);
  go(r); r.offer('office'); await r.live.idle();
  assert.equal(r.files().length, 0);
  assert.equal(r.state().onAir, true);
});

test('the 30 names go round, the last 6 are listed, each time at a new address', async () => {
  const r = rig(); go(r);
  for (let i = 0; i < 35; i++) { r.offer(); await r.live.idle(); }
  assert.equal(new Set(r.files().map((f) => f.name)).size, 30);
  const uris = r.last('index.m3u8').split('\n').filter((l) => l.startsWith('s'));
  assert.equal(uris.length, 6);
  assert.match(uris[0], /^s\d\d\.ts\?n=\d+$/);
  assert.doesNotMatch(r.last('index.m3u8'), /DISCONTINUITY\n|Signature/);
});

test('a slow network drops the oldest, says so, and marks the hole', async () => {
  let open; const wait = new Promise((ok) => { open = ok; });
  const r = rig({ gate: () => wait }); go(r);
  for (let i = 0; i < 6; i++) r.offer();
  open(); await r.live.idle();
  assert.deepEqual(r.files().map((f) => f.body), ['bytes of f0', 'bytes of f4', 'bytes of f5']);
  assert.match(r.last('index.m3u8'), /#EXT-X-DISCONTINUITY\n/);
  assert.equal(r.live.info().lagging, true);
});

test('hidden: no video, no current athlete, the ranking stays; back only with footage from after the athlete left', async () => {
  const r = rig(); go(r);
  r.live.noteEvent({ id: 1, rows: [{ name: 'Ann' }], next: [], current: { name: 'Ann' } });
  await r.live.idle();
  assert.equal(r.state().event.current.name, 'Ann');
  r.live.hide('private', true); r.offer(); await r.live.idle();
  assert.equal(r.files().length, 0);
  assert.deepEqual([r.state().hidden, r.state().event.current, r.state().event.rows.length], [true, undefined, 1]);
  const began = r.clock.t - 1000;
  r.live.hide('private', false);
  r.offer('gym', began); r.offer(); await r.live.idle(); // still on the platform
  assert.equal(r.files().length, 0);
  r.clock.t += 10_000; r.offer(); await r.live.idle();
  assert.equal(r.files().length, 1);
});

test('one reason less is not enough to be shown again', async () => {
  const r = rig(); go(r);
  r.live.hide('hand', true); r.live.hide('lift', true); r.live.hide('lift', false);
  r.clock.t += 60_000; r.offer(); await r.live.idle();
  assert.equal(r.files().length, 0);
});

test('hidden while a file is being sent: it is not listed', async () => {
  let open; const wait = new Promise((ok) => { open = ok; });
  const r = rig({ gate: () => wait }); go(r);
  r.offer(); r.live.hide('hand', true); open(); await r.live.idle();
  assert.equal(r.last('index.m3u8'), undefined);
});

test('the set shown is the one of the person who went live, without the coach cue', async () => {
  const r = rig(); go(r);
  r.live.noteSetInfo({ exercise: 'Snatch', weight: '60 kg', hint: 'private', by: { id: 7, name: 'Bo' } }); await r.live.idle();
  assert.equal(r.state().info, undefined);
  r.live.noteSetInfo({ exercise: 'Snatch', weight: '60 kg', hint: 'private', by: { id: 6, name: 'Jo' } }); await r.live.idle();
  assert.deepEqual(r.state().info, { name: 'Jo', exercise: 'Snatch', weight: '60 kg' });
});

test('stopped: the page is told, and nothing more is sent', async () => {
  const r = rig(); go(r); await r.live.stop();
  assert.equal(r.state().onAir, false);
  const n = r.puts.length;
  r.offer(); r.live.noteEvent({ id: 1 }); await r.live.idle();
  assert.equal(r.puts.length, n);
  assert.deepEqual(r.told.at(-1), { type: 'broadcast', on: false });
});

test('only our storage', () => {
  const r = rig(), t = targets(); t.segments[3] = { uploadUrl: 'https://evil.example/x' };
  assert.throws(() => r.live.start({ cameraId: 'gym', targets: t }), { code: 'HOST_NOT_ALLOWED' });
  assert.equal(r.live.info().on, false);
});

test('"hidden" that did not get through is sent again without waiting for the heartbeat', async () => {
  let down = false; const states = [];
  const live = createBroadcast({ gapMs: 0, read: async () => '', put: async ({ url }, body) => { if (down) { down = false; throw new Error('cut'); } if (url.pathname.endsWith('state.json')) states.push(JSON.parse(body)); } });
  live.start({ cameraId: 'gym', by: { id: 6 }, targets: targets() }); await live.idle();
  down = true; live.hide('hand', true);
  await live.idle(); await live.idle();
  assert.equal(states.at(-1).hidden, true);
  await live.stop();
});
