import test from 'node:test';
import assert from 'node:assert/strict';
import { Rests } from './rests.mjs';
import { emptyUntil } from './presence.mjs';

const S = 1000, info = (endsAt, id) => ({ restEndsAt: endsAt && endsAt * S, ...(id && { by: { id } }) });
const rests = (...said) => { const r = new Rests(); for (const [at, i] of said) r.note(i, at * S); return r; };

test('a set begins at most 30 s before the end of the rest before it', () => {
  const r = rests([100, info(280)], [320, info(500)]); // the second is announced with the set done at 320
  assert.equal(r.earliestStart(undefined, 320 * S), 250 * S);
  assert.equal(rests().earliestStart(undefined, 320 * S), null);
});

test('a set done before the end of its rest: the rule says nothing', () => {
  assert.equal(rests([100, info(280)]).earliestStart(undefined, 270 * S), null);
  assert.equal(rests([100, info(280)], [270, info()]).earliestStart(undefined, 270 * S), null); // cleared as the set is done
});

test('a rest made longer, or skipped, counts from its new end', () => {
  assert.equal(rests([100, info(280)], [200, info(340)]).earliestStart(undefined, 400 * S), 310 * S);
  assert.equal(rests([100, info(280)], [150, info()]).earliestStart(undefined, 300 * S), 120 * S);
});

test('each lifter has their own rest', () => {
  const r = rests([100, info(280, 1)], [110, info(200, 2)]);
  assert.equal(r.earliestStart({ id: 1 }, 320 * S), 250 * S);
  assert.equal(r.earliestStart({ id: 2 }, 320 * S), 170 * S);
});

test('movement inside the rest is left out, the set before it is not', () => {
  const r = rests([100, info(280)]);
  assert.equal(r.outside(120 * S, 200 * S), null);
  assert.deepEqual(r.outside(220 * S, 300 * S), { fromMs: 250 * S, toMs: 300 * S });
  assert.deepEqual(r.outside(60 * S, 115 * S), { fromMs: 60 * S, toMs: 115 * S });
});

test('nobody in the picture: until when; a pose worker that does not look says nothing', () => {
  const looks = (from, to, p) => Array.from({ length: (to - from) * 2 }, (_, i) => ({ t: from * S + i * 500, p }));
  assert.equal(emptyUntil(looks(0, 60, null), 0, 60 * S), 60 * S);
  assert.equal(emptyUntil([...looks(0, 40, null), ...looks(40, 60, [])], 0, 60 * S), 39_500);
  assert.equal(emptyUntil(looks(0, 60, []), 0, 60 * S), 0);
  assert.equal(emptyUntil([], 0, 3 * S), 0);
  assert.equal(emptyUntil([...looks(0, 10, null), ...looks(30, 60, null)], 0, 60 * S), 9_500);
});
