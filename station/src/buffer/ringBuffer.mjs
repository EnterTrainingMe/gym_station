import { spawn } from 'node:child_process';
import { readdir, rm, mkdir } from 'node:fs/promises';
import { SEG, segStart } from './segments.mjs';
import { restreamUrl } from '../live/go2rtc.mjs';
import { log } from '../logging/log.mjs';

const KEEP_S = 180; // ring length per camera

export const bufferDir = (dataDir, cameraId) => `${dataDir}/buf/${cameraId}`;

// One ffmpeg per camera, copy codec, wall-clock named segments. Restarts itself until stopped.
export async function startRingBuffer(dataDir, camera) {
  const dir = bufferDir(dataDir, camera.id);
  await mkdir(dir, { recursive: true });
  let stopped = false, child = null, sweeper = null;
  const startedAt = Date.now();
  const start = () => {
    child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'warning', '-rtsp_transport', 'tcp', '-i', restreamUrl(camera.id),
      '-c', 'copy', '-f', 'segment', '-segment_time', String(SEG), '-strftime', '1', `${dir}/seg_%s.ts`], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err = (err + d).slice(-1000); });
    child.on('error', (e) => log('error', 'ffmpeg_spawn_failed', { cameraId: camera.id, code: e.code === 'ENOENT' ? 'FFMPEG_MISSING' : 'UNKNOWN', message: e.message })); // not recoverable: no restart
    child.on('exit', (c) => {
      if (stopped) return;
      log('warn', 'buffer_ffmpeg_exited', { cameraId: camera.id, exit: c, stderr: err });
      setTimeout(start, 3000);
    });
  };
  start();
  sweeper = setInterval(async () => {
    const limit = Date.now() / 1000 - KEEP_S;
    for (const n of await readdir(dir).catch(() => [])) if (segStart(n) < limit) await rm(`${dir}/${n}`, { force: true });
  }, 30_000);

  return {
    startedAt,
    /** Seconds since the newest segment began (Infinity when none): small = the camera is really being recorded. */
    async newestSegmentAgeS() {
      const starts = (await readdir(dir).catch(() => [])).map(segStart).filter((n) => !Number.isNaN(n));
      return starts.length ? Date.now() / 1000 - Math.max(...starts) : Infinity;
    },
    async stop() {
      stopped = true; clearInterval(sweeper); child?.kill('SIGTERM');
      await rm(dir, { recursive: true, force: true });
    },
  };
}
