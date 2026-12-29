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

test('freeze: the display moves a frozen view by a frame and everybody learns where it is; a live screen ignores it', async () => {
  const handle = makeHandler('/nowhere', { list: () => [{ id: 'cam' }], statusOf: async () => ({ status: 'online' }) }), sent = [];
  const at = Date.now() - 60_000;
  await handle({ type: 'freeze', at }, (m) => sent.push(m));
  assert.deepEqual(sent, []); // nothing is frozen
  await handle({ type: 'screen', panes: [{ kind: 'live', cameraId: 'cam' }], at }, () => {});
  await handle({ type: 'freeze', at: at + 40 }, (m) => sent.push(m));
  assert.equal(sent.at(-1).at, at + 40);
  assert.equal(handle.snapshot().find((m) => m.type === 'screen').at, at + 40);
});

test('a set done films the cameras on the screen, not the one the phone has selected', async () => {
  const done = [], handle = makeHandler('/nowhere', { list: () => ['a', 'b', 'c'].map((id) => ({ id })), statusOf: async () => ({ status: 'online' }) }, { onSetDone: (m) => done.push([m.cameraId, m.cameraIds]) });
  const say = (m) => handle(m, () => {}), clip = { kind: 'clip', clipId: '00000000-0000-0000-0000-000000000000' };
  await say({ type: 'screen', panes: [{ kind: 'live', cameraId: 'b' }] });
  await say({ type: 'setDone', cameraId: 'a' });
  await say({ type: 'screen', panes: [clip] });
  await say({ type: 'setDone', cameraId: 'a' });
  await say({ type: 'screen', panes: [{ kind: 'live', cameraId: 'b' }, { kind: 'live', cameraId: 'c' }] });
  await say({ type: 'setDone', cameraId: 'c' });
  await say({ type: 'startSet', cameraId: 'b' });
  await say({ type: 'setDone', cameraId: 'b' });
  await say({ type: 'startSet', cameraId: 'c' });
  await say({ type: 'setDone', cameraId: 'a' }); // both are recorded by hand
  assert.deepEqual(done, [['b', ['b']], ['a', []], ['c', ['b', 'c']], ['c', ['c']]]);
});
