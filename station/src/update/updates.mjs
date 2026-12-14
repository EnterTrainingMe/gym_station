import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { StationError } from '../errors/errors.mjs';
import { log } from '../logging/log.mjs';

// Releases are the version tags of the public image; the station only ASKS for one (data/update-request), the Pi's own
// updater (update/update.sh, outside Docker) installs it. No Docker control from the web page.
const REPO = 'entertrainingme/gym-station';
const CHECK_EVERY_MS = 6 * 3600_000;
const STUCK_AFTER_MS = 15 * 60_000; // power cut mid-update: don't show "updating" for ever

const parts = (v) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(v ?? '')?.slice(1).map(Number);

/** true when `candidate` is a release newer than `current`; any release is newer than a hand-built ("dev") station. */
export function isNewer(candidate, current) {
  const a = parts(candidate), b = parts(current);
  if (!a) return false;
  if (!b) return true;
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i] > b[i];
}

export async function latestRelease(fetchImpl = fetch) {
  const get = async (url, headers) => {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`${new URL(url).pathname} answered ${res.status}`);
    return res.json();
  };
  const { token } = await get(`https://ghcr.io/token?scope=repository:${REPO}:pull`);
  // shortcut: one page of tags, follow the Link header past ~1000 releases
  const { tags = [] } = await get(`https://ghcr.io/v2/${REPO}/tags/list?n=1000`, { authorization: `Bearer ${token}` });
  return tags.filter(parts).reduce((best, t) => (isNewer(t, best) ? t : best), null);
}

export function createUpdates({ dataDir, current, isBusy, fetchImpl = fetch, now = Date.now }) {
  let latest = null;
  const read = (name) => readFile(`${dataDir}/${name}`, 'utf8').catch(() => null);

  async function check() {
    try { latest = await latestRelease(fetchImpl); }
    catch (e) { log('warn', 'update_check_failed', { message: e.message }); } // offline gym: keep what we knew
  }

  async function status() {
    let state = null;
    try { state = JSON.parse(await read('update-state.json')); } catch { /* none yet */ }
    if (state?.state === 'installing' && now() - state.at > STUCK_AFTER_MS) state = { ...state, state: 'failed' };
    const updatable = await stat(`${dataDir}/updater-installed`).then(() => true, () => false);
    const requested = (await read('update-request'))?.trim() || null;
    return { current, latest, available: updatable && isNewer(latest, current), requested, state };
  }

  async function request() {
    if (!(await status()).available) throw new StationError('NO_UPDATE', 'nothing to install', 409);
    if (isBusy()) throw new StationError('UPDATE_BUSY', 'a set is being recorded', 409);
    await writeFile(`${dataDir}/update-request.tmp`, latest);
    await rename(`${dataDir}/update-request.tmp`, `${dataDir}/update-request`);
    log('info', 'update_requested', { from: current, to: latest });
  }

  const start = () => { check(); setInterval(check, CHECK_EVERY_MS).unref(); };
  return { check, status, request, start };
}
