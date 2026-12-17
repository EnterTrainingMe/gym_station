import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { listClips, thumbnail, importClip } from './clips.mjs';

test('listClips: newest first, skips clips without a sidecar', async () => {
  const dir = await mkdtemp(`${tmpdir()}/clips-`);
  await mkdir(`${dir}/clips`);
  const id = (n) => `00000000-0000-0000-0000-00000000000${n}`;
  for (const [n, at] of [[1, 1000], [2, 5000]]) {
    await writeFile(`${dir}/clips/${id(n)}.mp4`, 'x');
    await writeFile(`${dir}/clips/${id(n)}.json`, JSON.stringify({ cameraId: 'work', startedAt: at, endedAt: at + 10000 }));
  }
  await writeFile(`${dir}/clips/${id(3)}.mp4`, 'x'); // old clip, no sidecar
  const l = await listClips(dir);
  assert.deepEqual(l.map((c) => c.clipId), [id(2), id(1)]);
  assert.equal(l[0].durationS, 12); // 10 s + 2 s pre-roll
});

import { utimes, readdir } from 'node:fs/promises';
import { sweepClips, msUntilNext } from './clips.mjs';

test('sweepClips removes files older than the ttl (mp4, sidecar, leftovers) and keeps fresh ones', async () => {
  const dir = await mkdtemp(`${tmpdir()}/sweep-`);
  await mkdir(`${dir}/clips`);
  const old = new Date(Date.now() - 30 * 3600e3);
  for (const n of ['old.mp4', 'old.json', 'old.txt', 'fresh.mp4']) await writeFile(`${dir}/clips/${n}`, 'x');
  for (const n of ['old.mp4', 'old.json', 'old.txt']) await utimes(`${dir}/clips/${n}`, old, old);
  assert.equal(await sweepClips(dir, { ttlMs: 24 * 3600e3 }), 3);
  assert.deepEqual(await readdir(`${dir}/clips`), ['fresh.mp4']);
});

test('msUntilNext: the next 04:00 UTC, today or tomorrow', () => {
  const at = (h) => Date.UTC(2026, 11, 9, h);
  assert.equal(msUntilNext(4, at(3)), 3600e3);
  assert.equal(msUntilNext(4, at(5)), 23 * 3600e3);
  assert.equal(msUntilNext(4, at(4)), 24 * 3600e3);
});

import { deleteClip } from './clips.mjs';
import { readdir as ls } from 'node:fs/promises';

test('deleteClip removes the mp4 and its sidecar, and is idempotent', async () => {
  const dir = await mkdtemp(`${tmpdir()}/del-`);
  await mkdir(`${dir}/clips`);
  const id = '00000000-0000-0000-0000-0000000000aa';
  await writeFile(`${dir}/clips/${id}.mp4`, 'x');
  await writeFile(`${dir}/clips/${id}.json`, '{}');
  assert.equal(await deleteClip(dir, id), true);
  assert.deepEqual(await ls(`${dir}/clips`), []);
  assert.equal(await deleteClip(dir, id), false);
});

test('deleteClip removes the thumbnail with the clip', async () => {
  const dir = await mkdtemp(`${tmpdir()}/clips-`);
  await mkdir(`${dir}/clips`);
  const id = '00000000-0000-0000-0000-000000000009';
  for (const ext of ['mp4', 'json', 'jpg', 'overlay.json']) await writeFile(`${dir}/clips/${id}.${ext}`, 'x');
  assert.equal(await thumbnail(dir, id), `${dir}/clips/${id}.jpg`); // already there: ffmpeg is not run
  assert.equal(await deleteClip(dir, id), true);
  assert.deepEqual(await readdir(`${dir}/clips`), []);
});

test('importClip: a file that is not a video is refused and leaves nothing behind', async () => {
  const dir = await mkdtemp(`${tmpdir()}/clips-`);
  await assert.rejects(importClip(dir, Readable.from([Buffer.from('not a video')])), { code: 'CLIP_CUT_FAILED' });
  assert.deepEqual(await readdir(`${dir}/clips`), []);
});
