import test from 'node:test';
import assert from 'node:assert/strict';
import { ringPlaylist } from './delayed.mjs';

const T = Date.UTC(2026, 11, 17, 20);
const seg = (seq, run = 0, durS = 2) => ({ seq, run, name: `s${seq}.ts`, startMs: T + seq * 2000, durS });
const url = (s) => `u/${s.seq}`;
const numbered = (p) => { const l = p.split('\n'), first = Number(/SEQUENCE:(\d+)/.exec(p)[1]); return l.filter((x) => x.startsWith('u/')).map((u, i) => [u, first + i]); };

test('a segment keeps its number when the playlist slides (hls.js matches refreshes by number)', () => {
  const all = Array.from({ length: 10 }, (_, i) => seg(i));
  const before = new Map(numbered(ringPlaylist(all.slice(0, 8), url)));
  for (const [uri, n] of numbered(ringPlaylist(all.slice(2, 10), url))) if (before.has(uri)) assert.equal(n, before.get(uri));
});

test('live, dated, with the real lengths', () => {
  const p = ringPlaylist([seg(5), seg(6, 0, 4.066)], url);
  assert.match(p, /#EXT-X-TARGETDURATION:5\n/); // never shorter than a segment
  assert.match(p, /#EXT-X-PROGRAM-DATE-TIME:2026-12-17T20:00:12\.000Z\n#EXTINF:4\.066,\nu\/6/);
  assert.ok(!p.includes('ENDLIST'));
  assert.equal(ringPlaylist([], url), null);
});

test('an ffmpeg restart is a discontinuity, counted once it slid out', () => {
  const p = ringPlaylist([seg(1, 0), seg(2, 1)], url);
  assert.match(p, /DISCONTINUITY-SEQUENCE:0/);
  assert.equal(p.match(/#EXT-X-DISCONTINUITY\n/g).length, 1);
  assert.match(ringPlaylist([seg(2, 1)], url), /DISCONTINUITY-SEQUENCE:1/);
});
