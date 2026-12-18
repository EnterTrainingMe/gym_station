import { readFile, readdir } from 'node:fs/promises';

// "Where did something happen": the session already stores one motion sample per second per camera
// (sessions/<id>/events.jsonl: {"t":ms,"cam":"front","m":0.013}). The timeline shows it as bars and jumps between peaks.
const NOISE_PER_S = 0.008; // a bucket quieter than this per second is an empty gym (the tracker's own floor is 0.004)

/** samples [{t, m}] -> levels 0..100 per bucket, relative to the busiest one. */
export function bucketActivity(samples, fromMs, toMs, bucketMs) {
  const sums = new Array(Math.max(1, Math.ceil((toMs - fromMs) / bucketMs))).fill(0);
  for (const { t, m } of samples) {
    const i = Math.floor((t - fromMs) / bucketMs);
    if (i >= 0 && i < sums.length) sums[i] += m;
  }
  const noise = NOISE_PER_S * bucketMs / 1000, max = Math.max(...sums);
  return sums.map((v) => (v < noise ? 0 : Math.round(100 * Math.min(1, v / max))));
}

/** Local maxima worth jumping to: at least [minLevel], and [minGapMs] apart (the stronger one wins). Epoch ms of the bucket centre. */
export function findPeaks(levels, fromMs, bucketMs, { minLevel = 35, minGapMs = 60_000 } = {}) {
  const peaks = [];
  levels.forEach((v, i) => {
    if (v < minLevel || v < (levels[i - 1] ?? 0) || v < (levels[i + 1] ?? 0)) return;
    const at = fromMs + i * bucketMs + bucketMs / 2, last = peaks.at(-1);
    if (last && at - last.at < minGapMs) { if (v > last.v) { last.at = at; last.v = v; } return; }
    peaks.push({ at, v });
  });
  return peaks.map((p) => p.at);
}

/** Motion samples of [cameraId] between the two moments, from every session folder of the day. */
export async function readSamples(dataDir, cameraId, fromMs, toMs) {
  const out = [], root = `${dataDir}/sessions`;
  for (const id of await readdir(root).catch(() => [])) {
    const text = await readFile(`${root}/${id}/events.jsonl`, 'utf8').catch(() => '');
    for (const line of text.split('\n')) {
      if (!line.includes('"m"')) continue;
      try {
        const e = JSON.parse(line);
        if (e.cam === cameraId && Number.isFinite(e.m) && e.t >= fromMs && e.t < toMs) out.push({ t: e.t, m: e.m });
      } catch { /* a half-written last line */ }
    }
  }
  return out;
}

export async function activityOf({ dataDir, cameraId, fromMs, toMs, bucketMs = 20_000 }) {
  const levels = bucketActivity(await readSamples(dataDir, cameraId, fromMs, toMs), fromMs, toMs, bucketMs);
  return { fromMs, toMs, bucketMs, levels, peaks: findPeaks(levels, fromMs, bucketMs) };
}
