import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSetClips } from './setClip.mjs';

const T = 1_000_000_000;
function make(find, cut) {
  const cuts = [], sent = [], dropped = [], measured = [];
  const run = createSetClips({ dataDir: '/d', manager: {}, now: () => T, find, startOf: async () => T - 62_000,
    cut: cut ?? (async (_d, _c, from, to) => { cuts.push([from - T, to - T]); return `clip${cuts.length}`; }),
    drop: async (_d, id) => dropped.push(id), broadcast: (m) => sent.push(m), onClip: (id) => measured.push(id) });
  return { run, cuts, sent, dropped, measured };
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
