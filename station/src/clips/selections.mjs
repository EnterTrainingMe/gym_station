// The set finder's proposal next to what the athlete then selected: data/selections/<clipId>.json.gz. Skeleton only,
// no video, so it outlives the clip. `station_engine` replays a sample as it is, to measure a better set finder.
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';

// shortcut: newest 500 only (~100 MB at most); copy them off the Pi when training on more.
const MAX_SAMPLES = 500;

const path = (dataDir, id) => `${dataDir}/selections/${id}.json.gz`;

export async function saveSample(dataDir, id, sample, max = MAX_SAMPLES) {
  const dir = `${dataDir}/selections`;
  await mkdir(dir, { recursive: true });
  await writeFile(path(dataDir, id), gzipSync(JSON.stringify(sample)));
  const names = await readdir(dir);
  if (names.length <= max) return;
  const aged = await Promise.all(names.map(async (n) => [(await stat(`${dir}/${n}`)).mtimeMs, n]));
  for (const [, n] of aged.sort((a, b) => a[0] - b[0]).slice(0, names.length - max)) await rm(`${dir}/${n}`, { force: true });
}

/** {startMs, endMs} in the clip. false when that clip has no sample (not a set kept whole). */
export async function saveChoice(dataDir, id, { startMs, endMs } = {}) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs) return false;
  const raw = await readFile(path(dataDir, id)).catch(() => null);
  if (!raw) return false;
  await writeFile(path(dataDir, id), gzipSync(JSON.stringify({ ...JSON.parse(gunzipSync(raw)), chosen: { startMs, endMs } })));
  return true;
}
