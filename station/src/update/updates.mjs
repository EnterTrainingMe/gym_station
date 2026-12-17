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

const KEEP_VERSIONS = 10; // what the phone offers to go back to

/** Every release of the image, newest first. */
export async function releases(fetchImpl = fetch) {
  const get = async (url, headers) => {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`${new URL(url).pathname} answered ${res.status}`);
    return res.json();
  };
  const { token } = await get(`https://ghcr.io/token?scope=repository:${REPO}:pull`);
  // shortcut: one page of tags, follow the Link header past ~1000 releases
  const { tags = [] } = await get(`https://ghcr.io/v2/${REPO}/tags/list?n=1000`, { authorization: `Bearer ${token}` });
  return tags.filter(parts).sort((a, b) => (isNewer(a, b) ? -1 : isNewer(b, a) ? 1 : 0));
}

export async function latestRelease(fetchImpl = fetch) {
  return (await releases(fetchImpl))[0] ?? null;
}

export function createUpdates({ dataDir, current, isBusy, fetchImpl = fetch, now = Date.now }) {
  let latest = null, versions = [];
  const read = (name) => readFile(`${dataDir}/${name}`, 'utf8').catch(() => null);

  async function check() {
    try { versions = (await releases(fetchImpl)).slice(0, KEEP_VERSIONS); latest = versions[0] ?? null; }
    catch (e) { log('warn', 'update_check_failed', { message: e.message }); } // offline gym: keep what we knew
  }

  async function status() {
    let state = null;
    try { state = JSON.parse(await read('update-state.json')); } catch { /* none yet */ }
    if (state?.state === 'installing' && now() - state.at > STUCK_AFTER_MS) state = { ...state, state: 'failed' };
    const updatable = await stat(`${dataDir}/updater-installed`).then(() => true, () => false);
    const requested = (await read('update-request'))?.trim() || null;
    return { current, latest, available: updatable && isNewer(latest, current), requested, state, versions, canInstall: updatable };
  }

  /** No [version]: the latest release, if newer. With one: any listed release but the running one, older ones included (going back after a bad update). */
  async function request(version) {
    const s = await status();
    const target = version ?? latest;
    const ok = version ? s.canInstall && versions.includes(version) && version !== current : s.available;
    if (!ok) throw new StationError('NO_UPDATE', version ? `${version} cannot be installed from here` : 'nothing to install', 409);
    if (isBusy()) throw new StationError('UPDATE_BUSY', 'a set is being recorded', 409);
    await writeFile(`${dataDir}/update-request.tmp`, target);
    await rename(`${dataDir}/update-request.tmp`, `${dataDir}/update-request`);
    log('info', 'update_requested', { from: current, to: target, rollback: !isNewer(target, current) });
  }

  const start = () => { check(); setInterval(check, CHECK_EVERY_MS).unref(); };
  return { check, status, request, start };
}
