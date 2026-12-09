import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { loadCameras, saveCameras, publicCamera, rtspUrlOf, idFromName } from './cameras.mjs';

const tmp = async () => `${await mkdtemp(`${tmpdir()}/c-`)}/c.json`;
const load = async (v) => { const f = await tmp(); await writeFile(f, JSON.stringify(v)); return loadCameras(f); };

test('rejects path-like ids and duplicates; missing file or empty list = no cameras yet', async () => {
  await assert.rejects(load([{ id: '../x', rtspUrl: 'rtsp://a' }]), { code: 'INVALID_CAMERA' });
  await assert.rejects(load([{ id: 'a', rtspUrl: 'rtsp://a' }, { id: 'a', rtspUrl: 'rtsp://b' }]), { code: 'DUPLICATE_CAMERA' });
  assert.deepEqual(await load([]), []);
  assert.deepEqual(await loadCameras(await tmp()), []);
});

test('public view hides credentials', () => {
  assert.deepEqual(publicCamera({ id: 'a', name: 'A', rtspUrl: 'rtsp://u:p@h', password: 'x' }), { id: 'a', name: 'A' });
});

test('builds the rtsp url from parts, encoding special characters', () => {
  assert.equal(rtspUrlOf({ host: '192.168.1.5', user: 'me', password: 'p@ss:w/rd' }), 'rtsp://me:p%40ss%3Aw%2Frd@192.168.1.5:554/stream1');
  assert.equal(rtspUrlOf({ host: 'h', user: 'u', password: 'p', path: 'stream2', port: 8554 }), 'rtsp://u:p@h:8554/stream2');
});

test('ids come from names and stay unique', () => {
  assert.equal(idFromName('Front Left!', []), 'front-left');
  assert.equal(idFromName('Front', ['front']), 'front-2');
  assert.equal(idFromName('???', []), 'camera');
});

test('save then load round-trips', async () => {
  const f = await tmp();
  await saveCameras(f, [{ id: 'a', name: 'A', host: 'h', user: 'u', password: 'p' }]);
  assert.equal((await loadCameras(f))[0].id, 'a');
});
