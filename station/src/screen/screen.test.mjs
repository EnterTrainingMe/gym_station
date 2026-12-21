import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanScreen, cleanSetInfo, withLive, defaultScreen } from './screen.mjs';
import { makeHandler } from '../realtime/protocol.mjs';

const CLIP = '11111111-1111-1111-1111-111111111111', CLIP2 = '22222222-2222-2222-2222-222222222222';

test('cleanScreen: up to four panes, live or recordings', () => {
  const live = { kind: 'live', cameraId: 'a' }, clip = { kind: 'clip', clipId: CLIP };
  assert.deepEqual(cleanScreen({ panes: [live] }, ['a']), { panes: [live] });
  assert.equal(cleanScreen({ panes: Array(4).fill(live) }, ['a']).panes.length, 4);
  assert.deepEqual(cleanScreen({ panes: [clip, { kind: 'clip', clipId: CLIP2, junk: 1 }] }, []).panes[1], { kind: 'clip', clipId: CLIP2 });
});

test('cleanScreen refuses unknown cameras, bad clip ids, empty and too many panes', () => {
  assert.equal(cleanScreen({ panes: [{ kind: 'live', cameraId: 'zzz' }] }, ['a']), null);
  assert.equal(cleanScreen({ panes: [{ kind: 'clip', clipId: '../../etc/passwd' }] }, []), null);
  assert.equal(cleanScreen({ panes: [] }, []), null);
  assert.equal(cleanScreen({ panes: Array(5).fill({ kind: 'live', cameraId: 'a' }) }, ['a']), null);
  assert.equal(cleanScreen({ panes: [{ kind: 'script' }] }, []), null);
});

test('the live window needs a recording and a known camera; only known layers hide', () => {
  const panes = [{ kind: 'clip', clipId: CLIP }];
  const s = cleanScreen({ panes, pip: 'a', hide: ['pose', 'x'] }, ['a']);
  assert.deepEqual([s.pip, s.hide], ['a', ['pose']]);
  assert.equal(cleanScreen({ panes, pip: 'zzz' }, ['a']).pip, undefined);
  assert.equal(cleanScreen({ panes: [{ kind: 'live', cameraId: 'a' }], pip: 'a' }, ['a']).pip, undefined);
});

test('cleanSetInfo trims, caps and needs an exercise', () => {
  assert.deepEqual(cleanSetInfo({ exercise: ' Squat ', set: '2/4', weight: '100 kg', hint: 'x'.repeat(500), junk: 1 }).hint.length, 300);
  assert.equal(cleanSetInfo({ set: '2/4' }), null);
  assert.equal(cleanSetInfo(null), null);
});

test('withLive: starting a set switches to that camera unless it is already on screen', () => {
  const s = { panes: [{ kind: 'live', cameraId: 'a' }, { kind: 'clip', clipId: CLIP }] };
  assert.equal(withLive(s, 'a'), s);
  assert.deepEqual(withLive(s, 'b'), defaultScreen('b'));
});

test('handler: the screen is stored, broadcast and replayed to a new client; a removed camera falls back', async () => {
  let cams = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
  const handle = makeHandler('/nowhere', { list: () => cams, statusOf: async () => ({ status: 'online' }) });
  const sent = [];
  assert.deepEqual(handle.snapshot()[0], { type: 'screen', panes: [{ kind: 'live', cameraId: 'a' }] }); // default
  await handle({ type: 'screen', panes: [{ kind: 'live', cameraId: 'b' }] }, (m) => sent.push(m));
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
  const handle = makeHandler('/nowhere', { list: () => [{ id: 'a' }] });
  const sent = [];
  const all = (m) => sent.push(m);
  await handle({ type: 'playback', pane: 0, action: 'step', value: -1, junk: 1 }, all);
  assert.deepEqual(sent.at(-1), { type: 'playback', pane: 0, action: 'step', value: -1 });
  await handle({ type: 'playback', action: 'pause' }, all);
  assert.deepEqual(sent.at(-1), { type: 'playback', pane: null, action: 'pause' });
  await handle({ type: 'playback', action: 'speed', value: 0.5 }, all);
  assert.deepEqual(sent.at(-1), { type: 'playback', pane: null, action: 'speed', value: 0.5 });
  const n = sent.length;
  await handle({ type: 'playback', action: 'seek' }, all); // no value
  await handle({ type: 'playback', action: 'format' }, all);
  assert.equal(sent.length, n);
  await handle({ type: 'playhead', panes: [{ pane: 1, t: 2, start: 0, end: 5, paused: true }, { pane: 7, t: 1, start: 0, end: 2 }] }, all);
  assert.deepEqual(handle.snapshot().at(-1).panes, [{ pane: 1, t: 2, start: 0, end: 5, paused: true }]);
  await handle({ type: 'screen', panes: [{ kind: 'live', cameraId: 'a' }] }, all);
  assert.equal(handle.snapshot().length, 1); // a new screen forgets the old positions
});

test('set info keeps what the watch-like panel shows', () => {
  const info = { exercise: 'Plank', set: '1/3', reps: '00:30', next: 'Squat 5@100kg', restS: 90, holdStartedAt: 1000, holdS: 30, rpe: '8' };
  const out = cleanSetInfo({ ...info, junk: 1 });
  for (const [k, v] of Object.entries(info)) assert.equal(out[k], v, k);
  assert.equal(out.junk, undefined);
});

test('delay is kept as whole seconds, capped, and dropped when 0 or junk', () => {
  const live = [{ kind: 'live', cameraId: 'a' }];
  assert.equal(cleanScreen({ panes: live, delay: 60.4 }, ['a']).delay, 60);
  assert.equal(cleanScreen({ panes: live, delay: 99999 }, ['a']).delay, 14400);
  assert.equal('delay' in cleanScreen({ panes: live, delay: 0 }, ['a']), false);
  assert.equal('delay' in cleanScreen({ panes: live, delay: 'x' }, ['a']), false);
});

test('cleanSetInfo keeps tempo, complex format and wearables', () => {
  const i = cleanSetInfo({ exercise: 'Clean', tempo: '3 - 1 - 1 - 0', format: 'Clean + Jerk', wearables: 'Belt', junk: 1 });
  assert.deepEqual([i.tempo, i.format, i.wearables, i.junk], ['3 - 1 - 1 - 0', 'Clean + Jerk', 'Belt', undefined]);
});

test('a display report goes to the diagnostics, not to the phones', async () => {
  const handle = makeHandler('/nowhere', { list: () => [{ id: 'a' }] }), sent = [];
  await handle({ type: 'displayReport', stats: [{ cameraId: 'a', delayS: 20 }], error: { details: 'stuck', fatal: true } }, (m) => sent.push(m));
  assert.deepEqual(sent, []);
  assert.equal(handle.display().stats[0].delayS, 20);
  await handle({ type: 'displayReport', stats: 'x'.repeat(9000) }, () => {});
  assert.equal(handle.display().stats[0].delayS, 20);
});

test('a frozen view: `at` is kept (and makes the view a delayed one), the future and junk are dropped', () => {
  const live = [{ kind: 'live', cameraId: 'a' }], at = Date.now() - 90_000;
  const s = cleanScreen({ panes: live, at: at + 0.4 }, ['a']);
  assert.equal(s.at, at);
  assert.equal(s.delay, 1);
  assert.equal('at' in cleanScreen({ panes: live, at: Date.now() + 60_000 }, ['a']), false);
  assert.equal('at' in cleanScreen({ panes: live, at: 'x' }, ['a']), false);
});
