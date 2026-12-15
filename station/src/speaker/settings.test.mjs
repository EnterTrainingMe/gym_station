import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanSettings, createSettings } from './settings.mjs';

test('cleanSettings: defaults, range, mute only when true', () => {
  assert.deepEqual(cleanSettings(null), { volume: 0.8, muted: false, speaker: null }); // opt-in: no speaker by default
  assert.deepEqual(cleanSettings({ volume: 7, muted: 'yes', speaker: 'nope' }), { volume: 0.8, muted: false, speaker: null });
  assert.deepEqual(cleanSettings({ volume: 0.333, muted: true, speaker: 'f0:ef:86:50:83:86' }), { volume: 0.33, muted: true, speaker: 'F0:EF:86:50:83:86' });
});
test('settings survive a restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spk-'));
  await (await createSettings(dir)).update({ muted: true, volume: 0.5 });
  assert.deepEqual((await createSettings(dir)).get(), { volume: 0.5, muted: true, speaker: null });
});
