import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanScreen, cleanSetInfo, withLive, defaultScreen } from './screen.mjs';
import { makeHandler } from '../realtime/protocol.mjs';

const CLIP = '11111111-1111-1111-1111-111111111111', CLIP2 = '22222222-2222-2222-2222-222222222222';

test('cleanScreen: one live pane, or two clips side by side', () => {
  assert.deepEqual(cleanScreen({ layout: 'single', panes: [{ kind: 'live', cameraId: 'a' }] }, ['a']), { layout: 'single', panes: [{ kind: 'live', cameraId: 'a' }] });
  const two = cleanScreen({ layout: 'split', panes: [{ kind: 'clip', clipId: CLIP }, { kind: 'clip', clipId: CLIP2, range: { start: 1, end: 5 } }] }, []);
  assert.equal(two.layout, 'split');
  assert.equal(two.panes.length, 2);
  assert.deepEqual(two.panes[1].range, { start: 1, end: 5 });
});

test('cleanScreen refuses unknown cameras, bad clip ids, empty and too many panes', () => {
  assert.equal(cleanScreen({ panes: [{ kind: 'live', cameraId: 'zzz' }] }, ['a']), null);
  assert.equal(cleanScreen({ panes: [{ kind: 'clip', clipId: '../../etc/passwd' }] }, []), null);
  assert.equal(cleanScreen({ panes: [] }, []), null);
  assert.equal(cleanScreen({ layout: 'split', panes: Array(3).fill({ kind: 'live', cameraId: 'a' }) }, ['a']), null);
  assert.equal(cleanScreen({ panes: [{ kind: 'script' }] }, []), null);
});

test('split with one pane stays single', () => {
  assert.equal(cleanScreen({ layout: 'split', panes: [{ kind: 'live', cameraId: 'a' }] }, ['a']).layout, 'single');
});

test('cleanSetInfo trims, caps and needs an exercise', () => {
  assert.deepEqual(cleanSetInfo({ exercise: ' Squat ', set: '2/4', weight: '100 kg', hint: 'x'.repeat(500), junk: 1 }).hint.length, 300);
  assert.equal(cleanSetInfo({ set: '2/4' }), null);
  assert.equal(cleanSetInfo(null), null);
});

test('withLive: starting a set switches to that camera unless it is already on screen', () => {
  const s = { layout: 'split', panes: [{ kind: 'live', cameraId: 'a' }, { kind: 'clip', clipId: CLIP }] };
  assert.equal(withLive(s, 'a'), s);
  assert.deepEqual(withLive(s, 'b'), defaultScreen('b'));
});

test('handler: the screen is stored, broadcast and replayed to a new client; a removed camera falls back', async () => {
  let cams = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
  const handle = makeHandler('/tmp', { list: () => cams, statusOf: async () => ({ status: 'online' }) });
  const sent = [];
  assert.deepEqual(handle.snapshot()[0], { type: 'screen', layout: 'single', panes: [{ kind: 'live', cameraId: 'a' }] }); // default
  await handle({ type: 'screen', layout: 'single', panes: [{ kind: 'live', cameraId: 'b' }] }, (m) => sent.push(m));
  assert.equal(sent[0].panes[0].cameraId, 'b');
  assert.equal(handle.snapshot()[0].panes[0].cameraId, 'b');
  cams = [{ id: 'a', name: 'A' }]; // b was removed
  assert.equal(handle.snapshot()[0].panes[0].cameraId, 'a');
  await handle({ type: 'setInfo', info: { exercise: 'Squat', set: '1/3' } }, (m) => sent.push(m));
  assert.equal(handle.snapshot()[1].info.exercise, 'Squat');
  await handle({ type: 'screen', panes: [{ kind: 'live', cameraId: 'nope' }] }, (m) => sent.push(m));
  assert.equal(sent.at(-1).type, 'error');
});

test('playback commands are relayed clean, the playhead is replayed to a late phone', async () => {
  const handle = makeHandler('/tmp', { list: () => [{ id: 'a' }] });
  const sent = [];
  const all = (m) => sent.push(m);
  await handle({ type: 'playback', pane: 0, action: 'step', value: -1, junk: 1 }, all);
  assert.deepEqual(sent.at(-1), { type: 'playback', pane: 0, action: 'step', value: -1 });
  await handle({ type: 'playback', action: 'pause' }, all);
  assert.deepEqual(sent.at(-1), { type: 'playback', pane: null, action: 'pause' });
  const n = sent.length;
  await handle({ type: 'playback', action: 'seek' }, all); // no value
  await handle({ type: 'playback', action: 'format' }, all);
  assert.equal(sent.length, n);
  await handle({ type: 'playhead', panes: [{ pane: 1, t: 2, start: 0, end: 5, paused: true }, { pane: 7 }] }, all);
  assert.deepEqual(handle.snapshot().at(-1).panes, [{ pane: 1, t: 2, start: 0, end: 5, paused: true }]);
  await handle({ type: 'screen', panes: [{ kind: 'live', cameraId: 'a' }] }, all);
  assert.equal(handle.snapshot().length, 1); // a new screen forgets the old positions
});
