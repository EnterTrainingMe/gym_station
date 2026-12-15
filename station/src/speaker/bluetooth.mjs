import { execFile } from 'node:child_process';
import { StationError } from '../errors/errors.mjs';

const MAC = /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/i;
export const isMac = (s) => typeof s === 'string' && MAC.test(s);

/** `bluetoothctl devices` -> [{mac, name}] */
export function parseDevices(out) {
  return out.split('\n').map((l) => l.match(/^Device ((?:[0-9A-F]{2}:){5}[0-9A-F]{2}) (.*)$/i)).filter(Boolean)
    .map((m) => ({ mac: m[1].toUpperCase(), name: m[2].trim() }));
}

/** `bluetoothctl info MAC` -> flags. Only things that can play sound (A2DP "Audio Sink") are speakers: keyboards are hidden. */
export function parseInfo(out) {
  const yes = (k) => new RegExp(`^\\s*${k}: yes`, 'm').test(out);
  return { speaker: /Audio Sink/i.test(out), paired: yes('Paired'), connected: yes('Connected') };
}

const defaultRun = (args, timeoutMs) => new Promise((resolve, reject) => {
  // bluetoothctl exits non-zero on a refused connection: the text is the answer, so only a missing binary is an error.
  execFile('bluetoothctl', args, { timeout: timeoutMs }, (err, stdout, stderr) => {
    if (err?.code === 'ENOENT') return reject(new StationError('SPEAKER_UNAVAILABLE', 'bluetoothctl not installed', 503));
    resolve(`${stdout}\n${stderr}`);
  });
});

/** Bluetooth speakers through the host's bluetoothd (D-Bus mounted in the container). Commands run one at a time. */
export function createBluetooth({ run = defaultRun } = {}) {
  let chain = Promise.resolve();
  const bt = (args, timeoutMs = 15_000) => (chain = chain.catch(() => {}).then(() => run(args, timeoutMs)));

  async function list() {
    const known = parseDevices(await bt(['devices']));
    const infos = await Promise.all(known.map(async (d) => ({ ...d, ...parseInfo(await bt(['info', d.mac])) })));
    return infos.filter((d) => d.speaker).map(({ speaker, ...d }) => d);
  }
  const need = async (mac) => {
    if (!isMac(mac)) throw new StationError('INVALID_SPEAKER', 'bad address');
    const found = (await list()).find((d) => d.mac === mac.toUpperCase());
    if (!found) throw new StationError('SPEAKER_NOT_FOUND', 'not a known speaker: scan first', 404);
    return found;
  };

  return {
    list,
    /** The connected speaker (only [mac] when given: a speaker someone else connected is not ours). */
    connected: async (mac) => (await list()).find((d) => d.connected && (!mac || d.mac === mac)) ?? null,
    /** 8 s of discovery, then everything known. The speaker must be in pairing mode. */
    async scan() { await bt(['--timeout', '8', 'scan', 'on'], 20_000); return list(); },
    /** Pairs (first time), trusts it (so the Pi reconnects by itself when THIS speaker is switched on), connects. */
    async connect(mac) {
      const d = await need(mac);
      if (d.connected) { await bt(['trust', d.mac]); return; }
      if (!d.paired) await bt(['pair', d.mac], 25_000);
      await bt(['trust', d.mac]);
      const out = await bt(['connect', d.mac], 20_000);
      if (!/Connection successful/i.test(out)) throw new StationError('SPEAKER_CONNECT_FAILED', out.trim().split('\n').slice(-2).join(' | ').slice(0, 200), 502);
    },
    /** Also untrusts: a speaker that was switched off from the phone must not come back by itself. */
    async disconnect(mac) {
      const d = await need(mac);
      await bt(['disconnect', d.mac]);
      await bt(['untrust', d.mac]);
    },
  };
}
