import test from 'node:test';
import assert from 'node:assert/strict';
import { pairingUrl, pairingInfo } from './pairing.mjs';

test('pairing url carries host, port and token', () => {
  const u = new URL(pairingUrl({ host: '192.168.1.9', port: 8080, token: 'a b' }));
  assert.equal(u.protocol, 'gymstation:');
  assert.equal(u.searchParams.get('host'), '192.168.1.9');
  assert.equal(u.searchParams.get('port'), '8080');
  assert.equal(u.searchParams.get('token'), 'a b');
});

test('info includes a QR svg', async () => {
  const i = await pairingInfo({ port: 8080, token: 't', hostOverride: '192.168.1.9' });
  assert.ok(i.svg.startsWith('<svg') || i.svg.includes('<svg'));
});
