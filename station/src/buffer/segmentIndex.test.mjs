import test from 'node:test';
import assert from 'node:assert/strict';
import { SegmentIndex, parseSegmentLine } from './segmentIndex.mjs';

const T = 1_800_000_000_000;

test('network jitter does not move the clock: the smallest arrival delay wins', () => {
  const ix = new SegmentIndex();
  ix.newRun();
  const late = [300, 50, 900, 60];
  const segs = late.map((ms, i) => ix.add({ name: `s${i}.ts`, startS: i * 2, endS: i * 2 + 2 }, T + (i * 2 + 2) * 1000 + ms));
  assert.deepEqual(segs.slice(1).map((s) => s.startMs - T), [2050, 4050, 6050]);
});

test('numbers grow by exactly 1, also across an ffmpeg restart and after old footage is dropped', () => {
  const ix = new SegmentIndex();
  ix.newRun();
  for (let i = 0; i < 3; i++) ix.add({ name: `a${i}.ts`, startS: i * 4, endS: i * 4 + 4 }, T + (i * 4 + 4) * 1000);
  ix.newRun();
  ix.add({ name: 'b0.ts', startS: 0, endS: 2 }, T + 20_000);
  assert.deepEqual(ix.dropBefore(T + 5000).map((s) => s.name), ['a0.ts']);
  assert.deepEqual(ix.list().map((s) => [s.seq, s.run]), [[1, 0], [2, 0], [3, 1]]);
});

test('covering uses the real length of a segment (a 4 s keyframe interval lost the pre-roll)', () => {
  const ix = new SegmentIndex();
  ix.newRun();
  for (let i = 0; i < 4; i++) ix.add({ name: `${i}.ts`, startS: i * 4, endS: i * 4 + 4 }, T + (i * 4 + 4) * 1000);
  assert.deepEqual(ix.covering(T + 3500, T + 9000).map((s) => s.name), ['0.ts', '1.ts', '2.ts']);
  assert.deepEqual(ix.covering(T + 60_000, T + 70_000), []);
});

test('parseSegmentLine reads ffmpeg csv lines only', () => {
  assert.deepEqual(parseSegmentLine('/data/buf/a/seg_1_000002.ts,4.000000,6.066667'), { name: 'seg_1_000002.ts', startS: 4, endS: 6.066667 });
  assert.equal(parseSegmentLine('#EXTM3U'), null);
  assert.equal(parseSegmentLine('x.ts,4,4'), null);
});
