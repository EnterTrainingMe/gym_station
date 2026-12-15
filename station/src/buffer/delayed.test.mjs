import test from 'node:test';
import assert from 'node:assert/strict';
import { delayedPlaylist } from './delayed.mjs';

const names = Array.from({ length: 30 }, (_, i) => `seg_${1000 + i * 2}.ts`); // 1000..1058
const url = (s) => `u/${s}`;

test('the playlist ends delayS seconds in the past and only lists finished segments', () => {
  const p = delayedPlaylist(names, 1060, 20, url); // edge = 1040: last whole segment starts at 1038
  const uris = p.split('\n').filter((l) => l.startsWith('u/'));
  assert.deepEqual(uris, ['u/1030', 'u/1032', 'u/1034', 'u/1036', 'u/1038']);
  assert.match(p, /#EXT-X-MEDIA-SEQUENCE:1030/);
  assert.ok(!p.includes('ENDLIST')); // live: the player keeps asking for more
});

test('nothing that old yet -> null', () => {
  assert.equal(delayedPlaylist(names, 1060, 120, url), null);
  assert.equal(delayedPlaylist([], 1060, 10, url), null);
});
