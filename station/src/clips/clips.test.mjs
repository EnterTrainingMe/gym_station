import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { listClips } from './clips.mjs';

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
