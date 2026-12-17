// The display's pure modules (display/ has no test runner of its own).
import test from 'node:test';
import assert from 'node:assert/strict';
import { correction, locate, wallAt } from '../../../display/live/delayClock.js';
import { alignedTime } from '../../../display/playback/align.js';

const T = 1_800_000_000_000;
const frags = [{ start: 0, duration: 2, programDateTime: T }, { start: 2, duration: 4, programDateTime: T + 2000 }, { start: 6, duration: 2, programDateTime: T + 20_000 }];

test('a moment and its place in the player are each other\'s inverse', () => {
  assert.deepEqual(locate(frags, T + 3500), { pos: 3.5 });
  assert.equal(wallAt(frags, 3.5), T + 3500);
  assert.deepEqual(locate(frags, T + 21_000), { pos: 7 });
});

test('why a moment cannot be shown: too old for the footage, camera out, nothing newer', () => {
  assert.deepEqual(locate(frags, T - 4200), { waitS: 5 });
  assert.deepEqual(locate(frags, T + 10_000), { gap: true });
  assert.deepEqual(locate(frags, T + 30_000), { ended: true });
  assert.deepEqual(locate([], T), { waitS: null });
});

test('a few ms between two segments is not a gap', () => {
  const f = [{ start: 0, duration: 1.93, programDateTime: T }, { start: 2, duration: 2, programDateTime: T + 2000 }];
  assert.deepEqual(locate(f, T + 1960), { pos: 2 });
});

test('small drift = speed, big = jump', () => {
  assert.deepEqual(correction(0.05), { rate: 1 });
  assert.equal(correction(1.5).rate, 0.95); // ahead: slower
  assert.equal(correction(-1.5).rate, 1.05);
  assert.deepEqual(correction(-3), { jump: true });
});

test('two cameras of one set line up on the clock, two different sets on their start', () => {
  const a = { t: 5, start: 2, videoStartMs: T, duration: 30 }, b = { t: 0, start: 4, videoStartMs: T - 1500, duration: 30 };
  assert.equal(alignedTime(a, b), 6.5);
  assert.equal(alignedTime(a, { ...b, videoStartMs: T + 300_000 }), 7);
});
