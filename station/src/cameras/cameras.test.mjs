import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { loadCameras, publicCamera } from './cameras.mjs';

const load = async (v) => { const f = `${await mkdtemp(`${tmpdir()}/c-`)}/c.json`; await writeFile(f, JSON.stringify(v)); return loadCameras(f); };

test('rejects path-like ids, duplicates and empty lists', async () => {
  await assert.rejects(load([{ id: '../x', rtspUrl: 'rtsp://a' }]));
  await assert.rejects(load([{ id: 'a', rtspUrl: 'rtsp://a' }, { id: 'a', rtspUrl: 'rtsp://b' }]));
  await assert.rejects(load([]));
});
test('public view hides credentials', () => {
  assert.deepEqual(publicCamera({ id: 'a', name: 'A', rtspUrl: 'rtsp://u:p@h' }), { id: 'a', name: 'A' });
});
