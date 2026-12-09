import test from 'node:test';
import assert from 'node:assert/strict';
import { pickSegments } from './segments.mjs';

const names = ['seg_100.ts', 'seg_102.ts', 'seg_104.ts', 'seg_106.ts', 'junk.txt'];

test('picks covering segments and offset', () => {
  const r = pickSegments(names, 103, 105);
  assert.deepEqual(r.files, ['seg_102.ts', 'seg_104.ts']);
  assert.equal(r.offset, 1);
  assert.equal(r.duration, 2);
});
test('returns null when nothing is buffered', () => assert.equal(pickSegments(names, 10, 20), null));
