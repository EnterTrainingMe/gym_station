import test from 'node:test';
import assert from 'node:assert/strict';
import { delayedPlaylist } from './delayed.mjs';

const names = Array.from({ length: 30 }, (_, i) => `seg_${1000 + i * 2}.ts`); // 1000..1058
const url = (s) => `u/${s}`;

test('the playlist ends delayS seconds in the past and only lists finished segments', () => {
  const p = delayedPlaylist(names, 1060, 20, url); // edge = 1040: last whole segment starts at 1038
  const uris = p.split('\n').filter((l) => l.startsWith('u/'));
  assert.deepEqual(uris, ['u/1024', 'u/1026', 'u/1028', 'u/1030', 'u/1032', 'u/1034', 'u/1036', 'u/1038']);
  assert.match(p, /#EXT-X-MEDIA-SEQUENCE:1024/);
  assert.ok(!p.includes('ENDLIST')); // live: the player keeps asking for more
});

test('nothing that old yet -> null', () => {
  assert.equal(delayedPlaylist(names, 1060, 120, url), null);
  assert.equal(delayedPlaylist([], 1060, 10, url), null);
});

test('a segment still being written (long keyframe interval) is never listed', () => {
  const long = ['seg_1000.ts', 'seg_1002.ts', 'seg_1008.ts']; // 1002 lasts 6 s
  const p = delayedPlaylist(long, 1020, 15, url); // edge 1005: 1002 has not ended yet
  assert.deepEqual(p.split('\n').filter((l) => l.startsWith('u/')), ['u/1000']);
});
