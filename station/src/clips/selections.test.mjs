import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { saveChoice, saveSample } from './selections.mjs';

test('the choice is added to the proposal; bad input and unknown clips are refused; the oldest go', async () => {
  const dir = await mkdtemp(`${tmpdir()}/sel-`);
  try {
    await saveSample(dir, 'a', { suggested: null });
    assert.equal(await saveChoice(dir, 'a', { startMs: 5, endMs: 2 }), false);
    assert.equal(await saveChoice(dir, 'nope', { startMs: 1, endMs: 2 }), false);
    assert.equal(await saveChoice(dir, 'a', { startMs: 1, endMs: 2 }), true);
    assert.deepEqual(JSON.parse(gunzipSync(await readFile(`${dir}/selections/a.json.gz`))), { suggested: null, chosen: { startMs: 1, endMs: 2 } });
    await new Promise((r) => setTimeout(r, 20));
    await saveSample(dir, 'b', {}, 1);
    assert.deepEqual(await readdir(`${dir}/selections`), ['b.json.gz']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
