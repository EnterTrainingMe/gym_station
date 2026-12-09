import net from 'node:net';
import os from 'node:os';

/** Only LAN targets: the probe/scan endpoints must not be a way to reach arbitrary hosts. */
export function isLanHost(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (m) {
    const [a, b, c, d] = m.slice(1).map(Number);
    if ([a, b, c, d].some((x) => x > 255)) return false;
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return /^[a-z0-9-]+(\.local)?$/i.test(host); // single-label name or mDNS name
}

export function tcpOpen(host, port, timeoutMs = 700) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

/** This machine's LAN IPv4 (first non-internal). */
export function lanAddress() {
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) return i.address;
  return null;
}

// shortcut: scans the station's own /24 only; upgrade if cameras sit on another subnet/VLAN.
export async function scanRtsp({ port = 554, concurrency = 64 } = {}) {
  const me = lanAddress();
  if (!me) return [];
  const base = me.split('.').slice(0, 3).join('.');
  const hosts = Array.from({ length: 254 }, (_, i) => `${base}.${i + 1}`).filter((h) => h !== me);
  const found = [];
  for (let i = 0; i < hosts.length; i += concurrency) {
    const batch = hosts.slice(i, i + concurrency);
    (await Promise.all(batch.map((h) => tcpOpen(h, port)))).forEach((ok, k) => ok && found.push({ host: batch[k] }));
  }
  return found;
}
