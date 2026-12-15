import test from 'node:test';
import assert from 'node:assert/strict';
import { ActivityTracker, hintScale } from './activity.mjs';

// seconds [from, to) at energy e, then feed the tracker; returns every interval it emitted
function feed(tr, plan, scale = 1) {
  const out = [];
  for (const [from, to, e] of plan) for (let t = from; t < to; t++) out.push(...tr.push(t, e, scale));
  return out;
}

test('a set with pauses stays one clip, padded; rest around it is dropped', () => {
  const tr = new ActivityTracker();
  const out = feed(tr, [[0, 100, 0.0005], [100, 112, 0.05], [112, 120, 0.001], [120, 130, 0.05], [130, 200, 0.0005]]);
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].fromS, out[0].toS], [92, 137]); // 100-8 .. 129+8
  assert.equal(out[0].activeS, 22);
});

test('two sets separated by a long rest are two clips', () => {
  const out = feed(new ActivityTracker(), [[0, 10, 0.05], [10, 120, 0.0005], [120, 130, 0.05], [130, 200, 0.0005]]);
  assert.equal(out.length, 2);
});

test('someone walking past (a few active seconds) is not a clip', () => {
  assert.deepEqual(feed(new ActivityTracker(), [[0, 3, 0.05], [3, 100, 0.0005]]), []);
});

test('a burst longer than maxLenS is cut in chunks that join without a gap', () => {
  const tr = new ActivityTracker();
  const out = feed(tr, [[0, 250, 0.05], [250, 300, 0.0005]]);
  assert.ok(out.length >= 3);
  out.forEach((c, i) => i && assert.equal(c.fromS, out[i - 1].toS));
  assert.equal(out[0].fromS, -8);
});

test('a scene that is always a bit noisy raises the floor instead of recording forever', () => {
  const tr = new ActivityTracker();
  feed(tr, [[0, 600, 0.003]]); // under minAbs: never active
  assert.equal(tr.active, false);
  assert.ok(tr.threshold() >= 0.004);
});

test('a long set does not teach the floor that it is quiet', () => {
  const tr = new ActivityTracker();
  feed(tr, [[0, 90, 0.05]]);
  assert.ok(tr.floor < 0.001);
});

test('flush closes an open set at the end of the session', () => {
  const tr = new ActivityTracker();
  feed(tr, [[0, 10, 0.05]]);
  assert.equal(tr.flush().length, 1);
  assert.equal(tr.flush().length, 0);
});

test('hintScale: eager from 15 s before the rest ends to 90 s after', () => {
  const end = 1_000_000;
  assert.equal(hintScale(end, end - 20_000), 1);
  assert.equal(hintScale(end, end - 10_000), 0.6);
  assert.equal(hintScale(end, end + 60_000), 0.6);
  assert.equal(hintScale(end, end + 100_000), 1);
  assert.equal(hintScale(undefined, end), 1);
});

test('an eager threshold catches a weak movement a normal one ignores', () => {
  const weak = [[0, 20, 0.003]];
  assert.equal(feed(new ActivityTracker(), weak, 1).length + new ActivityTracker().flush().length, 0);
  const tr = new ActivityTracker();
  feed(tr, weak, 0.6);
  assert.equal(tr.flush().length, 1);
});
