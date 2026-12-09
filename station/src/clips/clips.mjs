import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, rm, mkdir, writeFile, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { SEG, pickSegments } from '../buffer/segments.mjs';
import { bufferDir } from '../buffer/ringBuffer.mjs';

const run = promisify(execFile);
const PRE_S = 2;                 // pre-roll added before the tap
const CLIP_TTL_MS = 2 * 86400e3; // phone downloads right away; keep 2 days

export const clipPath = (dataDir, id) => `${dataDir}/clips/${id}.mp4`;

// Waits for the segment holding `to` to close, then concat + trim (copy => keyframe-aligned).
export async function cutClip(dataDir, cameraId, fromMs, toMs) {
  await mkdir(`${dataDir}/clips`, { recursive: true });
  await new Promise((r) => setTimeout(r, (SEG + 1) * 1000));
  const dir = bufferDir(dataDir, cameraId);
  const sel = pickSegments(await readdir(dir), fromMs / 1000 - PRE_S, toMs / 1000);
  if (!sel) throw new Error('nothing buffered for that range');
  const id = randomUUID(), list = `${dataDir}/clips/${id}.txt`;
  await writeFile(list, sel.files.map((f) => `file '${dir}/${f}'`).join('\n'));
  await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-ss', String(sel.offset),
    '-t', String(sel.duration + PRE_S), '-c', 'copy', '-movflags', '+faststart', clipPath(dataDir, id)]);
  await rm(list);
  return id;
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
