import test from 'node:test';
import assert from 'node:assert/strict';
import { createBluetooth, parseDevices, parseInfo } from './bluetooth.mjs';

const INFO_SPK = 'Device F0:EF:86:50:83:86 (public)\n\tName: Salon\n\tPaired: yes\n\tConnected: no\n\tUUID: Audio Sink                (0000110b-0000-1000-8000-00805f9b34fb)\n';
const INFO_KBD = 'Device 11:93:1B:EC:23:1F (public)\n\tPaired: yes\n\tConnected: yes\n\tUUID: Human Interface Device\n';

test('parseDevices reads names, ignores noise', () => {
  assert.deepEqual(parseDevices('[NEW] x\nDevice f0:ef:86:50:83:86 Salon JBL\nDevice 11:93:1B:EC:23:1F Bluetooth Keyboard\n'),
    [{ mac: 'F0:EF:86:50:83:86', name: 'Salon JBL' }, { mac: '11:93:1B:EC:23:1F', name: 'Bluetooth Keyboard' }]);
});
test('parseInfo: speaker = Audio Sink; Paired/Connected flags', () => {
  assert.deepEqual(parseInfo(INFO_SPK), { speaker: true, paired: true, connected: false });
  assert.equal(parseInfo(INFO_KBD).speaker, false);
});

function fake(connectOut = 'Connection successful') {
  const calls = [];
  const run = async (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'devices') return 'Device F0:EF:86:50:83:86 Salon\nDevice 11:93:1B:EC:23:1F Bluetooth Keyboard\n';
    if (args[0] === 'info') return args[1].startsWith('F0') ? INFO_SPK : INFO_KBD;
    if (args[0] === 'connect') return connectOut;
    return '';
  };
  return { bt: createBluetooth({ run }), calls };
}

test('list hides non-speakers', async () => {
  assert.deepEqual(await fake().bt.list(), [{ mac: 'F0:EF:86:50:83:86', name: 'Salon', paired: true, connected: false }]);
});
test('connect trusts then connects; no pair when already paired', async () => {
  const { bt, calls } = fake();
  await bt.connect('f0:ef:86:50:83:86');
  assert.ok(calls.includes('trust F0:EF:86:50:83:86') && calls.includes('connect F0:EF:86:50:83:86') && !calls.some((c) => c.startsWith('pair')));
});
test('connect failure carries the reason; unknown/bad addresses are refused', async () => {
  await assert.rejects(fake('Failed to connect: org.bluez.Error.Failed').bt.connect('F0:EF:86:50:83:86'), { code: 'SPEAKER_CONNECT_FAILED' });
  await assert.rejects(fake().bt.connect('11:93:1B:EC:23:1F'), { code: 'SPEAKER_NOT_FOUND' }); // keyboard
  await assert.rejects(fake().bt.connect('nope'), { code: 'INVALID_SPEAKER' });
});

test('connect to an already connected speaker only trusts it; disconnect also untrusts', async () => {
  const calls = [];
  const bt = createBluetooth({ run: async (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'devices') return 'Device F0:EF:86:50:83:86 Salon\n';
    if (args[0] === 'info') return INFO_SPK.replace('Connected: no', 'Connected: yes');
    return '';
  } });
  await bt.connect('F0:EF:86:50:83:86');
  assert.ok(!calls.some((c) => c.startsWith('connect')));
  await bt.disconnect('F0:EF:86:50:83:86');
  assert.ok(calls.includes('disconnect F0:EF:86:50:83:86') && calls.includes('untrust F0:EF:86:50:83:86'));
  assert.equal(await bt.connected('11:11:11:11:11:11'), null); // someone else's connection is not ours
});
