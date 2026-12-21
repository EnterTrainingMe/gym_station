import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { cleanEvent, cleanLift, cleanLoading } from './event.mjs';
import { cleanSetInfo } from '../screen/screen.mjs';
import { makeHandler } from '../realtime/protocol.mjs';
import { checkTarget, createUploads } from '../clips/upload.mjs';
import { listClips, sweepClips } from '../clips/clips.mjs';

const id = (n) => `00000000-0000-0000-0000-00000000000${n}`;
const R2 = 'https://acc.r2.cloudflarestorage.com/b/k.mp4?X-Amz-Signature=s';

test('cleanLift: an attempt needs both its athlete and its set, otherwise the clip is "Unknown"', () => {
  assert.deepEqual(cleanLift({ eventId: 9, userId: 2, referenceSetId: 21, name: 'x' }), { eventId: 9, userId: 2, referenceSetId: 21 });
  assert.deepEqual(cleanLift({ eventId: 9, userId: 2 }), { eventId: 9 });
  assert.equal(cleanLift({ userId: 2, referenceSetId: 21 }), null);
  assert.equal(cleanLift(undefined), null);
});

test('cleanLoading: only real plates, also on the normal set card', () => {
  const loading = { bar: 20, collar: 2.5, plates: [25, 10] };
  assert.deepEqual(cleanLoading(loading), loading);
  assert.equal(cleanLoading({ bar: 20, plates: [7] }), undefined);
  assert.equal(cleanLoading({ bar: 0, plates: [] }), undefined);
  assert.deepEqual(cleanSetInfo({ exercise: 'Snatch', loading }).loading, loading);
});

test('cleanEvent caps and defaults; no id = the event is over', () => {
  const e = cleanEvent({ id: 9, title: 'Open', view: 'x', columns: [{ name: 'Snatch', attempts: 3 }, {}], rows: [{ name: 'A', total: '180', cells: [{ text: '80', state: 'done' }, { state: 'junk' }] }], current: { name: 'A', weight: '80 kg', endsAt: 5, result: 'maybe' }, next: [{ name: 'B' }, {}] });
  assert.equal(e.view, 'board');
  assert.deepEqual(e.columns, [{ name: 'Snatch', attempts: 3 }, { name: '', attempts: 1 }]);
  assert.deepEqual(e.rows[0].cells, [{ text: '80', state: 'done' }, { text: '', state: 'missing' }]);
  assert.deepEqual(e.current, { name: 'A', weight: '80 kg', endsAt: 5 });
  assert.deepEqual(e.next, [{ name: 'B' }]);
  assert.equal(cleanEvent(null), null);
});

test('the event is relayed and replayed to a display that joins; cancelSet stops without a clip; a private lift is announced to nobody', async () => {
  const seen = [], sent = [], manual = [];
  const handle = makeHandler('/nowhere', { list: () => [{ id: 'cam' }], statusOf: async () => ({}) }, { onPrivate: (on) => seen.push(on), onManual: (c, s) => manual.push(s) });
  await handle({ type: 'event', event: { id: 9 } }, (m) => sent.push(m));
  assert.equal(handle.snapshot().find((m) => m.type === 'event').event.id, 9);
  await handle({ type: 'startSet', cameraId: 'cam', lift: { eventId: 9 } }, () => {});
  await handle({ type: 'cancelSet', cameraId: 'cam' }, (m) => sent.push(m));
  assert.deepEqual([sent.at(-1), manual], [{ type: 'recording', cameraId: 'cam', on: false }, ['start', 'stop']]);
  const before = sent.length;
  await handle({ type: 'privateLift', on: true }, (m) => sent.push(m));
  assert.deepEqual([seen, sent.length], [[true], before]);
  await handle({ type: 'event', event: null }, () => {});
  assert.equal(handle.snapshot().some((m) => m.type === 'event'), false);
});

test('upload: our storage only, over https', () => {
  assert.equal(checkTarget({ uploadUrl: R2, headers: { 'Content-Type': 'video/mp4', host: 'x' } }).headers.host, undefined);
  for (const uploadUrl of ['http://a.r2.cloudflarestorage.com/x', 'https://evil.test/x', 'https://r2.cloudflarestorage.com.evil.test/x', 'https://u@a.r2.cloudflarestorage.com/x', 'nope', undefined]) {
    assert.throws(() => checkTarget({ uploadUrl }), { code: 'HOST_NOT_ALLOWED' });
  }
});

test('uploads go one at a time, a failure does not stop the next one, and the state is kept', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/up-`);
  await mkdir(`${dataDir}/clips`);
  for (const n of [1, 2]) {
    await writeFile(`${dataDir}/clips/${id(n)}.mp4`, 'x');
    await writeFile(`${dataDir}/clips/${id(n)}.json`, JSON.stringify({ cameraId: 'c', startedAt: n, endedAt: n + 1, ...(n === 1 && { lift: { eventId: 9 } }) }));
  }
  let running = 0, most = 0;
  const up = createUploads({ dataDir, put: async (_, file) => { most = Math.max(most, ++running); await new Promise((r) => setTimeout(r, 5)); running--; if (file.includes(id(1))) throw new Error('cut'); } });
  await Promise.all([up.enqueue(id(1), { uploadUrl: R2 }), up.enqueue(id(2), { uploadUrl: R2 }), up.enqueue(id(2), { uploadUrl: R2 })]);
  assert.equal(await up.stateOf(id(2)), 'queued');
  await up.idle();
  assert.deepEqual([most, await up.stateOf(id(1)), await up.stateOf(id(2))], [1, 'failed', 'sent']);
  await assert.rejects(up.enqueue(id(3), { uploadUrl: R2 }), { code: 'NO_FOOTAGE' });
  assert.deepEqual((await listClips(dataDir, { eventId: 9 })).map((c) => [c.clipId, c.lift]), [[id(1), { eventId: 9 }]]);
});

test('sweep: a lift of the event that was not sent waits a week, the others a day', async () => {
  const dir = await mkdtemp(`${tmpdir()}/evsweep-`);
  await mkdir(`${dir}/clips`);
  const put = async (n, ext, body, days) => { const f = `${dir}/clips/${id(n)}.${ext}`, t = new Date(Date.now() - days * 86400e3); await writeFile(f, body); await utimes(f, t, t); };
  for (const [n, days] of [[1, 2], [2, 2], [3, 8]]) { await put(n, 'mp4', 'x', days); await put(n, 'json', '{"lift":{"eventId":9}}', days); }
  await put(2, 'upload.json', '{"state":"sent"}', 2);
  await put(4, 'mp4', 'x', 2); await put(4, 'json', '{}', 2);
  await sweepClips(dir, { ttlMs: 86400e3 });
  assert.deepEqual((await readdir(`${dir}/clips`)).sort(), [`${id(1)}.json`, `${id(1)}.mp4`]);
});
