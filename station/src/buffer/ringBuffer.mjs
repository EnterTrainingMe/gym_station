import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { rm, mkdir } from 'node:fs/promises';
import { SegmentIndex, parseSegmentLine } from './segmentIndex.mjs';
import { restreamUrl } from '../live/go2rtc.mjs';
import { log } from '../logging/log.mjs';
import { redact } from '../errors/errors.mjs';

const SEG_S = 2;                 // asked for; a segment only ends at a keyframe, so it can be longer
const KEEP_MS = 180_000;         // ring length per camera
const MAX_HOLD_MS = 10 * 60_000; // a recording nobody stops does not fill the disk: its last 10 minutes are kept
const STALL_MS = 15_000;         // ffmpeg runs but finishes no segment (a stream that froze without closing): restart it
const TICK_MS = 5_000;
const RESTART_MS = 3_000;
const LOG_EVERY = 20;            // a camera off for hours is a line a minute, not one every 3 s

export const bufferDir = (dataDir, cameraId) => `${dataDir}/buf/${cameraId}`;

const inputArgs = (src) => (/^rtsp:/.test(src) ? ['-rtsp_transport', 'tcp', '-i', src] : ['-re', '-i', src]); // a file (tests) plays at real speed

/** One ffmpeg per camera, copy codec. It names every segment it finished, with its exact times. Restarts itself until stopped. */
export async function startRingBuffer(dataDir, camera, { source = restreamUrl(camera.id), spawnFfmpeg = spawn, stallMs = STALL_MS, tickMs = TICK_MS, restartMs = RESTART_MS, keepMs = KEEP_MS, onSegment = () => {} } = {}) {
  const dir = bufferDir(dataDir, camera.id);
  await rm(dir, { recursive: true, force: true }); // footage of a previous station: its times are unknown
  await mkdir(dir, { recursive: true });
  const index = new SegmentIndex(), holds = new Set();
  let stopped = false, child = null, retry = null, aliveAt = 0, lastSegmentAt = 0, fails = 0, restarts = 0, lastError = null;
  const startedAt = Date.now();

  const start = () => {
    index.newRun();
    aliveAt = Date.now();
    const me = child = spawnFfmpeg('ffmpeg', ['-hide_banner', '-loglevel', 'warning', ...inputArgs(source),
      '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', '-f', 'segment', '-segment_time', String(SEG_S), '-segment_list', 'pipe:1', '-segment_list_type', 'csv',
      `${dir}/seg_${aliveAt}_%06d.ts`], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '', missing = false, nth = 0;
    me.stderr.on('data', (d) => { err = (err + d).slice(-1000); });
    createInterface({ input: me.stdout }).on('line', (line) => {
      const seg = parseSegmentLine(line);
      if (!seg || stopped) return;
      aliveAt = lastSegmentAt = Date.now(); fails = 0;
      const indexed = index.add(seg, lastSegmentAt);
      onSegment(`${dir}/${seg.name}`, ++nth, indexed); // nth of this ffmpeg run
    });
    me.on('error', (e) => {
      missing = true; // not recoverable: no restart
      lastError = { at: Date.now(), message: e.message };
      log('error', 'ffmpeg_spawn_failed', { cameraId: camera.id, code: e.code === 'ENOENT' ? 'FFMPEG_MISSING' : 'UNKNOWN', message: e.message });
    });
    me.on('exit', (exit) => {
      if (stopped || missing) return;
      lastError = { at: Date.now(), exit, message: redact(err).slice(-300) };
      if (fails++ % LOG_EVERY === 0) log('warn', 'buffer_ffmpeg_exited', { cameraId: camera.id, exit, stderr: err, fails });
      restarts++;
      child = null;
      retry = setTimeout(start, restartMs);
    });
  };
  start();

  const tick = setInterval(async () => {
    const now = Date.now();
    if (child && now - aliveAt > stallMs) {
      aliveAt = now; // once per stall; the exit handler restarts it
      if (fails % LOG_EVERY === 0) log('warn', 'buffer_stalled', { cameraId: camera.id, stallMs });
      child.kill('SIGKILL');
    }
    const held = Math.max(Math.min(...holds, Infinity), now - MAX_HOLD_MS);
    for (const s of index.dropBefore(Math.min(now - keepMs, held))) await rm(`${dir}/${s.name}`, { force: true }).catch(() => {});
  }, tickMs);

  return {
    cameraId: camera.id, dir, startedAt, index,
    /** Seconds since a segment was last finished (Infinity when none): small = the camera is really being recorded. */
    segmentAgeS: () => (lastSegmentAt ? (Date.now() - lastSegmentAt) / 1000 : Infinity),
    /** Keeps footage from [fromMs] on until the returned function is called (a recording longer than the ring). */
    hold(fromMs) {
      const h = Object(fromMs); // its own identity: two recordings may start at the same moment
      holds.add(h);
      return () => holds.delete(h);
    },
    /** Resolves once the footage up to [toMs] is in finished segments, or after [timeoutMs] (the camera dropped out). */
    async closedUntil(toMs, timeoutMs = 12_000) {
      const giveUp = Date.now() + timeoutMs;
      while (!((index.last()?.endMs ?? 0) >= toMs) && Date.now() < giveUp) await new Promise((r) => setTimeout(r, 100));
    },
    stats: () => {
      const segs = index.list();
      return { segments: segs.length, bufferedS: segs.length ? Math.round((segs.at(-1).endMs - segs[0].startMs) / 1000) : 0, longestSegmentS: Math.max(0, ...segs.map((s) => +s.durS.toFixed(2))), restarts, holds: holds.size, ...(lastError && { lastError }) };
    },
    async stop() {
      stopped = true; clearInterval(tick); clearTimeout(retry); child?.kill('SIGTERM');
      await rm(dir, { recursive: true, force: true });
    },
  };
}
