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
const CLIP_TTL_MS = Number(process.env.CLIP_TTL_HOURS ?? 24) * 3600e3; // clips are pulled to the phone right away: keep one day

export const clipPath = (dataDir, id) => `${dataDir}/clips/${id}.mp4`;
export const thumbPath = (dataDir, id) => `${dataDir}/clips/${id}.jpg`;
// What the phone measured on the clip (skeleton, speed curve): drawn by the display. Not `<id>.json`, the listing sidecar.
export const overlayPath = (dataDir, id) => `${dataDir}/clips/${id}.overlay.json`;

/** The clip's thumbnail, made on first use. A frame just after the 2 s pre-roll (the start for a shorter clip). */
export async function thumbnail(dataDir, id) {
  const out = thumbPath(dataDir, id);
  for (const at of [PRE_S, 0]) {
    if (await stat(out).then((s) => s.size > 0, () => false)) break;
    await run('ffmpeg', ['-y', '-ss', String(at), '-i', clipPath(dataDir, id), '-frames:v', '1', '-vf', 'scale=320:-2', out]);
  }
  return out;
}

// Waits for the segment holding `to` to close (unless it is long closed), then concat + trim (copy => keyframe-aligned).
// [meta] goes into the sidecar: the session cutter marks its clips {auto: true, sessionId}.
export async function cutClip(dataDir, cameraId, fromMs, toMs, meta = {}) {
  await mkdir(`${dataDir}/clips`, { recursive: true });
  const closedFor = Date.now() - toMs;
  if (closedFor < (SEG + 1) * 1000) await new Promise((r) => setTimeout(r, (SEG + 1) * 1000 - closedFor));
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
  await thumbnail(dataDir, id).catch((e) => log('warn', 'thumbnail_failed', { cameraId, message: redact(e.message) }));
  // Sidecar for the phone's Recordings list: which camera, when the set started/ended.
  await writeFile(`${dataDir}/clips/${id}.json`, JSON.stringify({ cameraId, startedAt: fromMs, endedAt: toMs, ...meta }));
  return id;
}

/** Deletes one clip (mp4 + sidecar). false when it was not there. */
export async function deleteClip(dataDir, id) {
  const gone = await stat(clipPath(dataDir, id)).then(() => true, () => false);
  await rm(clipPath(dataDir, id), { force: true });
  await rm(`${dataDir}/clips/${id}.json`, { force: true });
  await rm(thumbPath(dataDir, id), { force: true });
  await rm(overlayPath(dataDir, id), { force: true });
  return gone;
}

/** Recent clips, newest first: [{clipId, cameraId, startedAt, durationS, sizeBytes, auto?, sessionId?}]. Clips without a sidecar are skipped. */
export async function listClips(dataDir, limit = 40) {
  const dir = `${dataDir}/clips`, out = [];
  for (const n of await readdir(dir).catch(() => [])) {
    const m = /^([0-9a-f-]{36})\.json$/.exec(n);
    if (!m) continue;
    try {
      const meta = JSON.parse(await readFile(`${dir}/${n}`, 'utf8'));
      const mp4 = await stat(clipPath(dataDir, m[1]));
      out.push({ clipId: m[1], cameraId: meta.cameraId, startedAt: meta.startedAt, durationS: Math.round((meta.endedAt - meta.startedAt) / 1000) + PRE_S, sizeBytes: mp4.size, ...(meta.auto && { auto: true, sessionId: meta.sessionId }) });
    } catch { /* clip or sidecar gone/corrupt: not listed */ }
  }
  return out.sort((a, b) => b.startedAt - a.startedAt).slice(0, limit);
}

/** Deletes everything in data/clips older than [ttlMs] (mp4, sidecar json, leftovers). Returns how many files went. */
export async function sweepClips(dataDir, { ttlMs = CLIP_TTL_MS, now = Date.now() } = {}) {
  const dir = `${dataDir}/clips`;
  let removed = 0;
  for (const n of await readdir(dir).catch(() => [])) {
    try {
      if (now - (await stat(`${dir}/${n}`)).mtimeMs > ttlMs) { await rm(`${dir}/${n}`, { force: true }); removed++; }
    } catch { /* vanished meanwhile */ }
  }
  return removed;
}

/** ms from [now] to the next [hourUtc]:00 UTC. */
export function msUntilNext(hourUtc, now = Date.now()) {
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hourUtc);
  return (next > now ? next : next + 86400e3) - now;
}

/** Cleans at boot (a Pi that was off for days must not keep stale clips), then every day at 04:00 UTC. */
export function scheduleClipSweep(dataDir, hourUtc = 4) {
  const run = (why) => sweepClips(dataDir).then((removed) => log('info', 'clips_swept', { why, removed })).catch((e) => log('warn', 'clips_sweep_failed', { message: e.message }));
  run('boot');
  const next = () => setTimeout(() => { run('daily'); next(); }, msUntilNext(hourUtc)).unref();
  next();
}
