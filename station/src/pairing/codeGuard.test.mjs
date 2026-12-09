import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCodeGuard } from './codeGuard.mjs';

test('right code passes, wrong code fails', () => {
  const g = makeCodeGuard('12345');
  assert.equal(g('12345'), 'ok');
  assert.equal(g('00000'), 'wrong');
  assert.equal(g(undefined), 'wrong');
});

test('5 wrong tries lock everything (even the right code) until the window passes', () => {
  let t = 0;
  const g = makeCodeGuard('12345', { now: () => t });
  for (let i = 0; i < 5; i++) assert.equal(g('99999'), 'wrong');
  assert.equal(g('12345'), 'locked');
  t = 61_000;
  assert.equal(g('12345'), 'ok');
});
