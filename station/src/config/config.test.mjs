import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { loadToken } from './config.mjs';

test('token is generated once and then stable; env wins', async () => {
  const dir = await mkdtemp(`${tmpdir()}/gs-`);
  const a = await loadToken(dir);
  assert.match(a, /^[0-9a-f]{24}$/);
  assert.equal(await loadToken(dir), a);
  assert.equal(await loadToken(dir, 'fromenv'), 'fromenv');
});
