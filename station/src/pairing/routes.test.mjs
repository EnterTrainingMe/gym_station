import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../http/server.mjs';
import { pairRoutes } from './routes.mjs';

async function withServer(fn) {
  const server = createServer([pairRoutes({ port: 1, token: 'longtoken', code: '12345' })]);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}
const post = (b, code) => fetch(`${b}/pair/code`, { method: 'POST', body: JSON.stringify({ code }) });

test('the right code returns the token; a wrong one is a 401 with a code', () => withServer(async (b) => {
  const bad = await post(b, '00000');
  assert.equal(bad.status, 401);
  assert.equal((await bad.json()).code, 'UNAUTHORIZED');
  const ok = await post(b, '12345');
  assert.deepEqual(await ok.json(), { token: 'longtoken' });
}));

test('after 5 wrong codes even the right one is refused with RATE_LIMITED (429)', () => withServer(async (b) => {
  for (let i = 0; i < 5; i++) await post(b, '99999');
  const r = await post(b, '12345');
  assert.equal(r.status, 429);
  const body = await r.text();
  assert.equal(JSON.parse(body).code, 'RATE_LIMITED');
  assert.ok(!body.includes('longtoken'));
}));
