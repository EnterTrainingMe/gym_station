import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';

// The display is served from "/", the API owns these prefixes: a display folder with the same name would be shadowed
// (a /setup/setupPanel.js request got a 401 on the Pi and the screen stayed black).
const API_PREFIXES = ['setup', 'cameras', 'clips', 'pair', 'ping', 'diagnostics', 'update', 'ws', 'session', 'sessions'];

test('no display file or folder shares a name with an API route', () => {
  const display = new URL('../../../display/', import.meta.url);
  const clash = readdirSync(display).filter((n) => API_PREFIXES.includes(n.replace(/\.\w+$/, '')));
  assert.deepEqual(clash, []);
});
