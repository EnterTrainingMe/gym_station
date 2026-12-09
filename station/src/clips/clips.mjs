import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, rm, mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { SEG, pickSegments } from '../buffer/segments.mjs';
import { bufferDir } from '../buffer/ringBuffer.mjs';
import { StationError, redact } from '../errors/errors.mjs';
import { log } from '../logging/log.mjs';

const run = promisify(execFile);
const PRE_S = 2;                 // pre-roll added before the tap
const CLIP_TTL_MS = 7 * 86400e3; // the phone lists them later (Recordings), so keep a week

export const clipPath = (dataDir, id) => `${dataDir}/clips/${id}.mp4`;

// Waits for the segment holding `to` to close, then concat + trim (copy => keyframe-aligned).
export async function cutClip(dataDir, cameraId, fromMs, toMs) {
  await mkdir(`${dataDir}/clips`, { recursive: true });
  await new Promise((r) => setTimeout(r, (SEG + 1) * 1000));
  const dir = bufferDir(dataDir, cameraId);
  const sel = pickSegments(await readdir(dir), fromMs / 1000 - PRE_S, toMs / 1000);
  if (!sel) throw new StationError('NO_FOOTAGE', `nothing buffered for ${cameraId} in that range`);
  const id = randomUUID(), list = `${dataDir}/clips/${id}.txt`;
  await writeFile(list, sel.files.map((f) => `file '${dir}/${f}'`).join('\n'));
  try {
    await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-ss', String(sel.offset),
      '-t', String(sel.duration + PRE_S), '-c', 'copy', '-movflags', '+faststart', clipPath(dataDir, id)]);
  } catch (e) {
    const code = e.code === 'ENOENT' ? 'FFMPEG_MISSING' : 'CLIP_CUT_FAILED';
    log('error', 'clip_cut_failed', { cameraId, code, stderr: redact(e.stderr ?? e.message).slice(-500) });
    throw new StationError(code, 'could not cut the clip', 500);
  }
  await rm(list);
  // Sidecar for the phone's Recordings list: which camera, when the set started/ended.
  await writeFile(`${dataDir}/clips/${id}.json`, JSON.stringify({ cameraId, startedAt: fromMs, endedAt: toMs }));
  return id;
}

/** Recent clips, newest first: [{clipId, cameraId, startedAt, durationS, sizeBytes}]. Clips without a sidecar are skipped. */
export async function listClips(dataDir, limit = 40) {
  const dir = `${dataDir}/clips`, out = [];
  for (const n of await readdir(dir).catch(() => [])) {
    const m = /^([0-9a-f-]{36})\.json$/.exec(n);
    if (!m) continue;
    try {
      const meta = JSON.parse(await readFile(`${dir}/${n}`, 'utf8'));
      const mp4 = await stat(clipPath(dataDir, m[1]));
      out.push({ clipId: m[1], cameraId: meta.cameraId, startedAt: meta.startedAt, durationS: Math.round((meta.endedAt - meta.startedAt) / 1000) + PRE_S, sizeBytes: mp4.size });
    } catch { /* clip or sidecar gone/corrupt: not listed */ }
  }
  return out.sort((a, b) => b.startedAt - a.startedAt).slice(0, limit);
}

export function sweepOldClips(dataDir) {
  setInterval(async () => {
    const dir = `${dataDir}/clips`;
    for (const n of await readdir(dir).catch(() => [])) {
      const s = await stat(`${dir}/${n}`);
      if (Date.now() - s.mtimeMs > CLIP_TTL_MS) await rm(`${dir}/${n}`, { force: true });
    }
  }, 3600e3);
}
