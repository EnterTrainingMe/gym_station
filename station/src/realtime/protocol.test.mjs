import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHandler } from './protocol.mjs';

test('refresh is relayed to everyone, and a recording in progress is part of the snapshot', async () => {
  const manager = { list: () => [{ id: 'cam' }], statusOf: async () => ({ status: 'online' }) };
  const handle = makeHandler('/nowhere', manager), sent = [];
  await handle({ type: 'refresh' }, (m) => sent.push(m));
  assert.deepEqual(sent, [{ type: 'refresh' }]);
  await handle({ type: 'startSet', cameraId: 'cam' }, () => {});
  assert.ok(handle.snapshot().some((m) => m.type === 'recording' && m.cameraId === 'cam' && m.on));
});

test('stop without a recording (the station restarted) is answered, not ignored', async () => {
  const handle = makeHandler('/nowhere', { list: () => [{ id: 'cam' }], statusOf: async () => ({ status: 'online' }) }), sent = [];
  await handle({ type: 'stopSet', cameraId: 'cam' }, (m) => sent.push(m));
  assert.deepEqual(sent.map((m) => [m.type, m.code]), [['clipFailed', 'NO_FOOTAGE']]);
});
