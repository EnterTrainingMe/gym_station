import net from 'node:net';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';

const run = promisify(execFile);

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

/** `iw dev <if> link` -> {ssid, signalDbm}. Pure, so it is tested without a radio. */
export function parseIwLink(text) {
  const ssid = /^\s*SSID:\s*(.+)$/m.exec(text)?.[1]?.trim();
  const signal = Number(/signal:\s*(-?\d+)/.exec(text)?.[1]);
  return { ...(ssid && { ssid }), ...(Number.isFinite(signal) && { signalDbm: signal }) };
}

/**
 * Which network the station is on, for the Pi screen and the phone: {type: 'wifi'|'ethernet', interface, address, ssid?, signalDbm?}
 * (the Wi-Fi name needs `iw`, in the image; without it the type and address are still said). Null without a network.
 */
export async function networkInfo() {
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    const ip = (list ?? []).find((i) => i.family === 'IPv4' && !i.internal);
    if (!ip) continue;
    const wifi = existsSync(`/sys/class/net/${name}/wireless`);
    const out = { type: wifi ? 'wifi' : 'ethernet', interface: name, address: ip.address };
    if (wifi) Object.assign(out, parseIwLink((await run('iw', ['dev', name, 'link'], { timeout: 3000 }).catch(() => ({ stdout: '' }))).stdout));
    return out;
  }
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
