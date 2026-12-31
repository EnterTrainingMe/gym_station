import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSetClips } from './setClip.mjs';

const T = 1_000_000_000;
function make(find, cut, extra) {
  const cuts = [], sent = [], dropped = [], measured = [], described = [];
  const run = createSetClips({ dataDir: '/d', manager: {}, now: () => T, find, startOf: async () => T - 62_000,
    cut: cut ?? (async (_d, _c, from, to) => { cuts.push([from - T, to - T]); return `clip${cuts.length}`; }),
    drop: async (_d, id) => dropped.push(id), describe: async (_d, id, more) => described.push([id, more]), broadcast: (m) => sent.push(m), onClip: (id) => measured.push(id), ...extra });
  return { run, cuts, sent, dropped, measured, described };
}

test('the set found: only that part is kept, measured and told to the phone', async () => {
  const s = make(async (_f, reps) => ({ startMs: 20_000, endMs: 35_000, reps }));
  await s.run({ cameraId: 'a', key: '0.0.1', sinceMs: 60_000, reps: 5 });
  assert.deepEqual(s.cuts, [[-60_000, 0], [-44_000, -25_000]]);
  assert.deepEqual(s.dropped, ['clip1']);
  assert.deepEqual(s.measured, ['clip2']);
  assert.deepEqual(s.sent, [{ type: 'setClip', cameraId: 'a', key: '0.0.1', clipId: 'clip2', reps: 5 }]);
});

test('nothing found, or the search crashed: the whole stretch stays, at most 150 s', async () => {
  for (const find of [async () => null, async () => { throw new Error('no engine'); }]) {
    const s = make(find);
    await s.run({ cameraId: 'a', key: 'k', sinceMs: 3_600_000, reps: 5 });
    assert.deepEqual(s.cuts, [[-150_000, 0]]);
    assert.deepEqual(s.dropped, []);
    assert.equal(s.sent[0].reps, 0);
  }
});

test('no footage: the phone is told, and the next set is still served', async () => {
  const s = make(async () => null, async () => { throw Object.assign(new Error('nothing'), { code: 'NO_FOOTAGE' }); });
  await s.run({ cameraId: 'a', key: 'k', sinceMs: 30_000 });
  await s.run({ cameraId: 'a', key: 'l', sinceMs: 30_000 });
  assert.deepEqual(s.sent.map((m) => [m.key, m.code]), [['k', 'NO_FOOTAGE'], ['l', 'NO_FOOTAGE']]);
});

test('kept for a hand selection: nothing is cut away, the set is proposed and sampled, not measured here', async () => {
  const samples = [];
  const s = make(async () => ({ startMs: 20_000, endMs: 35_000, reps: 5, input: { frames: [] } }), undefined,
    { sample: async (_d, id, x) => samples.push([id, x]) });
  await s.run({ cameraId: 'a', key: 'k', label: ' Squat · 1/3 ', sinceMs: 5_000, reps: 5, keep: true });
  const range = { startMs: 18_000, endMs: 37_000 };
  assert.deepEqual(s.cuts, [[-60_000, 0]]);
  assert.deepEqual(s.dropped, []);
  assert.deepEqual(s.measured, []);
  assert.deepEqual(s.described, [['clip1', { set: { key: 'k', label: 'Squat · 1/3', reps: 5, found: 5 }, suggested: range }]]);
  assert.deepEqual(samples, [['clip1', { frames: [], suggested: range, found: 5 }]]);
  assert.deepEqual(s.sent, [{ type: 'autoClip', cameraId: 'a', clipId: 'clip1' }, { type: 'setClip', cameraId: 'a', key: 'k', clipId: 'clip1', reps: 5, ...range }]);
});

test('sets done while a search runs are cut at once: the ring forgets', async () => {
  let finish;
  const s = make(() => new Promise((ok) => { finish = () => ok(null); }));
  s.run({ cameraId: 'a', key: 'k', sinceMs: 30_000, keep: true });
  const second = s.run({ cameraId: 'a', key: 'l', sinceMs: 30_000, keep: true });
  await new Promise((r) => setTimeout(r));
  assert.equal(s.cuts.length, 2);
  for (let i = 0; i < 2; i++) { await new Promise((r) => setTimeout(r)); finish(); }
  await second;
  assert.deepEqual(s.sent.filter((m) => m.type === 'setClip').map((m) => m.key), ['k', 'l']);
});

test('the phone points at the wrong camera: the one that saw the reps is cut, the video is not read again', async () => {
  let read = 0;
  const s = make(async () => { read++; return null; }, undefined, {
    tracks: (from) => ['a', 'b'].map((cameraId) => ({ cameraId, aspect: 1.8, frames: [{ t: from + 30_000, p: [] }] })),
    findIn: async (input) => (s.asks++ ? { startMs: 40_000, endMs: 52_000, reps: 5, input } : { input }), sample: async () => {} });
  s.asks = 0;
  await s.run({ cameraId: 'a', key: 'k', sinceMs: 5_000, reps: 5, keep: true });
  // The video starts 2 s before the stretch asked for.
  assert.deepEqual(s.sent.at(-1), { type: 'setClip', cameraId: 'b', key: 'k', clipId: 'clip1', reps: 5, startMs: 40_000, endMs: 56_000 });
  assert.equal(read, 0);
});

test('reps missing in the keypoints: the video of that camera is read, the better answer wins', async () => {
  const s = make(async () => ({ startMs: 41_000, endMs: 55_000, reps: 5, input: { frames: [] } }), undefined, {
    tracks: () => [{ cameraId: 'b', aspect: 1.8, frames: [] }],
    findIn: async (input) => ({ startMs: 40_000, endMs: 50_000, reps: 4, input }), sample: async () => {} });
  await s.run({ cameraId: 'a', key: 'k', sinceMs: 5_000, reps: 5, keep: true });
  assert.deepEqual(s.sent.at(-1), { type: 'setClip', cameraId: 'b', key: 'k', clipId: 'clip1', reps: 5, startMs: 39_000, endMs: 57_000 });
});

test('two lifters: each clip says whose it is, and a set already found is not given to the next one', async () => {
  const covered = [], asked = [];
  const s = make(async () => null, undefined, { shared: () => true, onCut: (...a) => covered.push(a), sample: async () => {},
    tracks: (from, to) => [{ cameraId: 'a', aspect: 1.8, frames: Array.from({ length: (to - from) / 1000 }, (_, i) => ({ t: from + i * 1000, p: [] })) }],
    findIn: async (input) => { asked.push(input.frames.length); return { startMs: 40_000, endMs: 52_000, reps: 3, input }; } });
  await s.run({ cameraId: 'a', key: 'k', sinceMs: 5_000, reps: 3, keep: true, by: { id: 1, name: 'Ann' } });
  await s.run({ cameraId: 'a', key: 'l', sinceMs: 5_000, reps: 3, keep: true, by: { id: 2, name: 'Bo' } });
  assert.deepEqual(asked, [60, 47]);
  assert.deepEqual(covered[0], ['a', T - 20_000, T - 8_000, { exact: true }]);
  assert.deepEqual(s.described.map(([, d]) => d.set.by.name), ['Ann', 'Bo']);
});

test('two cameras on the screen: both are kept, the set found on one is proposed on the other', async () => {
  const cams = [], starts = { clip1: T - 62_000, clip2: T - 63_000 };
  const s = make(undefined, async (_d, c) => { cams.push(c); return `clip${cams.length}`; }, { startOf: async (_d, id) => starts[id], sample: async () => {},
    tracks: () => [{ cameraId: 'b', aspect: 1.8, frames: [] }], findIn: async (input) => ({ startMs: 40_000, endMs: 52_000, reps: 5, input }) });
  await s.run({ cameraId: 'a', cameraIds: ['a', 'b'], key: 'k', sinceMs: 5_000, reps: 5, keep: true });
  assert.deepEqual(cams.sort(), ['a', 'b']);
  assert.deepEqual(s.described.map(([id, d]) => [id, d.suggested]), [['clip2', { startMs: 41_000, endMs: 57_000 }], ['clip1', { startMs: 40_000, endMs: 56_000 }]]);
});

test('one of the cameras is off: the other is still kept', async () => {
  for (const off of ['a', 'b']) {
    const s = make(async () => null, async (_d, c) => { if (c === off) throw Object.assign(new Error('off'), { code: 'NO_FOOTAGE' }); return `clip-${c}`; });
    await s.run({ cameraId: 'a', cameraIds: ['a', 'b'], key: 'k', sinceMs: 5_000, reps: 5, keep: true });
    assert.deepEqual(s.described.map(([id, d]) => [id, d.set.found]), [[off === 'a' ? 'clip-b' : 'clip-a', 0]]);
  }
});

test('the clip starts 30 s before the end of the rest at most, and when somebody is in the picture', async () => {
  const s = make(async () => null, undefined, { earliestStart: () => T - 50_000, sample: async () => {},
    tracks: (from) => [{ cameraId: 'a', aspect: 1.8, frames: [], emptyUntilMs: from + 15_000 }] });
  await s.run({ cameraId: 'a', key: 'k', sinceMs: 200_000, reps: 5, keep: true });
  assert.deepEqual(s.cuts, [[-35_000, 0]]);
});

test('a camera that saw nobody gives no clip; when none did, the phone is told', async () => {
  const views = (empty) => (from, to) => ['a', 'b'].map((cameraId) => ({ cameraId, aspect: 1.8, frames: [], emptyUntilMs: empty.includes(cameraId) ? to : from }));
  const cams = [], cut = async (_d, c) => { cams.push(c); return c; }, msg = { cameraId: 'a', cameraIds: ['a', 'b'], key: 'k', sinceMs: 5_000, reps: 5, keep: true };
  const one = make(async () => null, cut, { tracks: views(['a']), findIn: async (input) => ({ input }) });
  await one.run(msg);
  assert.deepEqual(cams, ['b']);
  const none = make(async () => null, cut, { tracks: views(['a', 'b']) });
  await none.run(msg);
  assert.deepEqual(cams, ['b']);
  assert.deepEqual(none.sent, [{ type: 'setClip', cameraId: 'a', key: 'k', code: 'NO_FOOTAGE' }]);
});
