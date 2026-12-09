import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../http/server.mjs';
import { setupRoutes } from './routes.mjs';

async function withServer(fn) {
  const server = createServer([setupRoutes({ isAuthorized: (u) => u.searchParams.get('token') === 't' })]);
  await new Promise((r) => server.listen(0, r));
  try { await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}
const post = (base, path, body) => fetch(base + path, { method: 'POST', body: JSON.stringify(body) });

test('snapshot needs the token', () => withServer(async (b) => {
  assert.equal((await post(b, '/setup/snapshot', {})).status, 401);
}));

test('snapshot refuses non-LAN hosts with a code', () => withServer(async (b) => {
  const r = await post(b, '/setup/snapshot?token=t', { host: '8.8.8.8', user: 'u', password: 'p' });
  assert.equal(r.status, 422);
  assert.equal((await r.json()).code, 'HOST_NOT_ALLOWED');
}));

test('snapshot of an unreachable camera says CAMERA_UNREACHABLE and never echoes the password', () => withServer(async (b) => {
  const r = await post(b, '/setup/snapshot?token=t', { host: '192.168.254.254', user: 'u', password: 'hunter2' });
  assert.equal(r.status, 422);
  const text = await r.text();
  assert.equal(JSON.parse(text).code, 'CAMERA_UNREACHABLE');
  assert.ok(!text.includes('hunter2'));
}));
