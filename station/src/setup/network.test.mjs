import test from 'node:test';
import assert from 'node:assert/strict';
import { isLanHost } from './network.mjs';

test('only private addresses and local names are allowed', () => {
  for (const ok of ['192.168.1.20', '10.0.0.5', '172.16.0.1', '172.31.255.1', 'tapo-cam', 'tapo.local']) assert.ok(isLanHost(ok), ok);
  for (const bad of ['8.8.8.8', '172.32.0.1', '127.0.0.1', 'example.com', '192.168.1.300', '192.168.1.5/x', '']) assert.ok(!isLanHost(bad), bad);
});
