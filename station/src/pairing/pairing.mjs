import QRCode from 'qrcode';
import { lanAddress, networkInfo } from '../setup/network.mjs';

/** What the phone scans: gymstation://pair?host=&port=&token= (parsed by StationPairing.tryParseUri in the app). */
export function pairingUrl({ host, port, token }) {
  return `gymstation://pair?host=${encodeURIComponent(host)}&port=${port}&token=${encodeURIComponent(token)}`;
}

export async function pairingInfo({ port, token, hostOverride }) {
  const host = hostOverride || lanAddress();
  if (!host) return { error: 'NO_NETWORK' };
  const url = pairingUrl({ host, port, token });
  return { host, port, token, url, network: await networkInfo(), svg: await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) };
}
