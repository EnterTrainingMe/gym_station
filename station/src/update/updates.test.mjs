import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createUpdates, isNewer, latestRelease } from './updates.mjs';

const registry = (tags) => async (url) => ({ ok: true, json: async () => (url.includes('/token') ? { token: 't' } : { tags }) });

test('versions compare as numbers, and only releases count', () => {
  assert.equal(isNewer('v1.10.0', 'v1.9.9'), true);
  assert.equal(isNewer('v1.2.0', 'v1.2.0'), false);
  assert.equal(isNewer('v1.1.0', 'v1.2.0'), false);
  assert.equal(isNewer('latest', 'v1.0.0'), false);
  assert.equal(isNewer('v0.1.0', 'dev'), true);
});

test('latest release ignores other tags', async () => {
  assert.equal(await latestRelease(registry(['latest', 'v1.2.0', 'v1.10.0', 'v1.9.0', 'v2.0.0-rc1'])), 'v1.10.0');
  assert.equal(await latestRelease(registry([])), null);
});

async function station(extra = {}) {
  const dataDir = await mkdtemp(`${tmpdir()}/upd-`);
  const updates = createUpdates({ dataDir, current: 'v1.0.0', isBusy: () => false, fetchImpl: registry(['v1.1.0']), ...extra });
  await updates.check();
  return { dataDir, updates };
}

test('a request is written only with an updater installed, a newer release and no recording', async () => {
  const bare = await station();
  await assert.rejects(bare.updates.request(), { code: 'NO_UPDATE' });

  let busy = true;
  const { dataDir, updates } = await station({ isBusy: () => busy });
  await writeFile(`${dataDir}/updater-installed`, '');
  await assert.rejects(updates.request(), { code: 'UPDATE_BUSY' });
  busy = false;
  await updates.request();
  assert.equal(await readFile(`${dataDir}/update-request`, 'utf8'), 'v1.1.0');
  assert.equal((await updates.status()).requested, 'v1.1.0');
});

test('an install that never finished reads as failed', async () => {
  const { dataDir, updates } = await station({ now: () => 3600_000 });
  await writeFile(`${dataDir}/update-state.json`, JSON.stringify({ state: 'installing', version: 'v1.1.0', at: 0 }));
  assert.equal((await updates.status()).state.state, 'failed');
});
