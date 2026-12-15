import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { createServer } from '../http/server.mjs';
import { sessionRoutes } from './routes.mjs';

async function boot() {
  const dataDir = await mkdtemp(`${tmpdir()}/sroutes-`);
  const calls = [];
  const sessions = { info: () => ({ on: false }), activeId: () => 'live', start: async () => (calls.push('start'), { on: true }), stop: async (w) => (calls.push(`stop:${w}`), { on: false }) };
  const server = createServer([sessionRoutes({ dataDir, sessions, isAuthorized: (u) => u.searchParams.get('token') === 't' })]);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { dataDir, calls, base, close: () => server.close() };
}

test('token required, switch on/off, list, download and delete (not the running one)', async () => {
  const r = await boot();
  try {
    assert.equal((await fetch(`${r.base}/session`)).status, 401);
    assert.equal((await (await fetch(`${r.base}/session?token=t`, { method: 'POST', body: '{"on":true}' })).json()).on, true);
    await fetch(`${r.base}/session?token=t`, { method: 'POST', body: '{"on":false}' });
    assert.deepEqual(r.calls, ['start', 'stop:user']);
    assert.equal((await fetch(`${r.base}/session?token=t`, { method: 'POST', body: '{}' })).status, 400);

    await mkdir(`${r.dataDir}/sessions/s-1/side`, { recursive: true });
    await writeFile(`${r.dataDir}/sessions/s-1/side/kp_1.jsonl.gz`, gzipSync('{"t":1}\n'));
    await writeFile(`${r.dataDir}/sessions/s-1/meta.json`, '{"id":"s-1","startedAt":5}');
    const list = await (await fetch(`${r.base}/sessions?token=t`)).json();
    assert.deepEqual(list.map((s) => [s.id, s.files]), [['s-1', ['side/kp_1.jsonl.gz']]]);
    const file = await fetch(`${r.base}/sessions/s-1/side/kp_1.jsonl.gz?token=t`);
    assert.equal(file.headers.get('content-type'), 'application/gzip');
    assert.equal((await fetch(`${r.base}/sessions/s-1/side/..%2F..%2Fx?token=t`)).status, 404);
    assert.equal((await fetch(`${r.base}/sessions/live?token=t`, { method: 'DELETE' })).status, 409);
    assert.equal((await fetch(`${r.base}/sessions/s-1?token=t`, { method: 'DELETE' })).status, 200);
    assert.deepEqual(await (await fetch(`${r.base}/sessions?token=t`)).json(), []);
  } finally { r.close(); }
});
