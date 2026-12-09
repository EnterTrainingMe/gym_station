import { spawn } from 'node:child_process';
import { readdir, rm, mkdir } from 'node:fs/promises';
import { SEG, segStart } from './segments.mjs';
import { restreamUrl } from '../live/go2rtc.mjs';

const KEEP_S = 180; // ring length per camera

export const bufferDir = (dataDir, cameraId) => `${dataDir}/buf/${cameraId}`;

// One ffmpeg per camera, copy codec, wall-clock named segments. Restarts itself.
export async function startRingBuffer(dataDir, camera) {
  const dir = bufferDir(dataDir, camera.id);
  await mkdir(dir, { recursive: true });
  const start = () => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'warning', '-rtsp_transport', 'tcp', '-i', restreamUrl(camera.id),
      '-c', 'copy', '-f', 'segment', '-segment_time', String(SEG), '-strftime', '1', `${dir}/seg_%s.ts`], { stdio: 'inherit' });
    p.on('error', (e) => console.error(`buffer[${camera.id}] ${e.message}`)); // e.g. ffmpeg missing: logged, no restart (not recoverable)
    p.on('exit', (c) => { console.error(`buffer[${camera.id}] ffmpeg exited ${c}, restart in 3s`); setTimeout(start, 3000); });
  };
  start();
  setInterval(async () => {
    const limit = Date.now() / 1000 - KEEP_S;
    for (const n of await readdir(dir)) if (segStart(n) < limit) await rm(`${dir}/${n}`, { force: true });
  }, 30_000);
}
