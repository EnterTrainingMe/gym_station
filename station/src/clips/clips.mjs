import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, rm, mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { StationError, redact } from '../errors/errors.mjs';
import { log } from '../logging/log.mjs';

const run = promisify(execFile);
const PRE_S = 2;                 // pre-roll added before the tap
const EVENT_TTL_MS = 7 * 86400e3;  // a lift of an event waits that long for the phone to send it
const CLIP_TTL_MS = Number(process.env.CLIP_TTL_HOURS ?? 24) * 3600e3; // clips are pulled to the phone right away: keep one day

export const clipPath = (dataDir, id) => `${dataDir}/clips/${id}.mp4`;
export const thumbPath = (dataDir, id) => `${dataDir}/clips/${id}.jpg`;
// What the phone measured on the clip (skeleton, speed curve): drawn by the display. Not `<id>.json`, the listing sidecar.
export const overlayPath = (dataDir, id) => `${dataDir}/clips/${id}.overlay.json`;
export const uploadPath = (dataDir, id) => `${dataDir}/clips/${id}.upload.json`; // sent to the video storage: clips/upload.mjs
export const analysisPath = (dataDir, id) => `${dataDir}/clips/${id}.analysis.json`; // the station's own measuring: src/analysis/

/** The clip's thumbnail, made on first use. A frame just after the 2 s pre-roll (the start for a shorter clip). */
export async function thumbnail(dataDir, id) {
  const out = thumbPath(dataDir, id);
  for (const at of [PRE_S, 0]) {
    if (await stat(out).then((s) => s.size > 0, () => false)) break;
    await run('ffmpeg', ['-y', '-ss', String(at), '-i', clipPath(dataDir, id), '-frames:v', '1', '-vf', 'scale=320:-2', out]);
  }
  return out;
}

/**
 * Cuts [fromMs, toMs] (plus the pre-roll) out of [ring], on whole segments: nothing is lost to a keyframe, and the moment
 * the video starts is known exactly (`videoStartMs`): two cameras, or the delayed view, can be lined up with it.
 * [meta] goes into the sidecar: the session cutter marks its clips {auto: true, sessionId}.
 */
export async function cutClip(dataDir, ring, fromMs, toMs, meta = {}) {
  if (!ring) throw new StationError('NO_FOOTAGE', 'that camera is gone');
  const { cameraId } = ring;
  await mkdir(`${dataDir}/clips`, { recursive: true });
  await ring.closedUntil(toMs);
  const segs = ring.index.covering(fromMs - PRE_S * 1000, toMs);
  if (!segs.length) throw new StationError('NO_FOOTAGE', `nothing buffered for ${cameraId} in that range`);
  const videoStartMs = segs[0].startMs;
  // Footage missing at the start, at the end or in the middle (camera dropped out, forgotten recording): said, never hidden.
  const missingS = Math.round((Math.max(0, videoStartMs - fromMs) + Math.max(0, toMs - segs.at(-1).endMs) + segs.slice(1).reduce((n, s, i) => n + Math.max(0, s.startMs - segs[i].endMs), 0)) / 1000);
  if (missingS > 1) log('warn', 'clip_footage_missing', { cameraId, missingS });
  const id = randomUUID(), list = `${dataDir}/clips/${id}.txt`;
  await writeFile(list, segs.map((s) => `file '${ring.dir}/${s.name}'`).join('\n'));
  try {
    await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', clipPath(dataDir, id)]);
  } catch (e) {
    const code = e.code === 'ENOENT' ? 'FFMPEG_MISSING' : 'CLIP_CUT_FAILED';
    log('error', 'clip_cut_failed', { cameraId, code, stderr: redact(e.stderr ?? e.message).slice(-500) });
    await rm(clipPath(dataDir, id), { force: true });
    throw new StationError(code, 'could not cut the clip', 500);
  } finally { await rm(list, { force: true }); }
  await thumbnail(dataDir, id).catch((e) => log('warn', 'thumbnail_failed', { cameraId, message: redact(e.message) }));
  // Sidecar for the phone's Recordings list: which camera, when the set started/ended.
  await writeFile(`${dataDir}/clips/${id}.json`, JSON.stringify({ cameraId, startedAt: Math.max(fromMs, videoStartMs), endedAt: toMs, videoStartMs, videoS: segs.reduce((n, s) => n + s.durS, 0), ...(missingS > 1 && { missingS }), ...meta }));
  return id;
}

/** Cuts by camera id; the clip remembers the frame rate of the camera that filmed it. */
export const cutFrom = (manager) => (dataDir, cameraId, fromMs, toMs, meta = {}) => {
  const fps = manager.list().find((c) => c.id === cameraId)?.video?.fps;
  return cutClip(dataDir, manager.ring(cameraId), fromMs, toMs, { ...(fps && { fps }), ...meta });
};

/** What the screen needs to play a clip: the measures, else the part that was asked for, and its place in time. Null = no such clip. */
export async function overlayOf(dataDir, id) {
  if (!(await stat(clipPath(dataDir, id)).catch(() => null))) return null;
  const read = (f) => readFile(f, 'utf8').then(JSON.parse).catch(() => ({})); // not written yet, or an older clip
  const meta = await read(`${dataDir}/clips/${id}.json`), measured = await read(overlayPath(dataDir, id));
  if (!meta.videoStartMs) return measured;
  const at = (ms) => Math.max(0, (ms - meta.videoStartMs) / 1000);
  const s = meta.suggested; // a set kept whole: the screen loops the part proposed
  const range = s ? { start: s.startMs / 1000, end: Math.min(s.endMs / 1000, meta.videoS) } : { start: at(meta.startedAt - PRE_S * 1000), end: Math.min(at(meta.endedAt), meta.videoS) };
  return { range, ...measured, videoStartMs: meta.videoStartMs, ...(meta.fps && { fps: meta.fps }) };
}

export const MAX_IMPORT_BYTES = 300 * 1024 * 1024;

/**
 * A video that was NOT filmed by the station (a set recorded with the phone) becomes a clip, so the screen can play it
 * like any other. [stream] = the raw mp4 (the phone uploads it). Listed under camera "phone".
 */
export async function importClip(dataDir, stream) {
  await mkdir(`${dataDir}/clips`, { recursive: true });
  const id = randomUUID(), file = clipPath(dataDir, id);
  let size = 0;
  const cap = new Transform({ transform(c, _e, done) { size += c.length; done(size > MAX_IMPORT_BYTES ? new StationError('INVALID_CAMERA', 'video too large', 413) : null, c); } });
  try {
    await pipeline(stream, cap, createWriteStream(file));
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
    const durationS = Math.max(1, Math.round(Number(stdout) || 0));
    await thumbnail(dataDir, id).catch(() => {});
    const now = Date.now(); // endedAt - startedAt + PRE_S is the duration the listing reports
    await writeFile(`${dataDir}/clips/${id}.json`, JSON.stringify({ cameraId: 'phone', startedAt: now, endedAt: now + Math.max(0, durationS - PRE_S) * 1000 }));
    return id;
  } catch (e) {
    await deleteClip(dataDir, id);
    if (e instanceof StationError) throw e;
    throw new StationError('CLIP_CUT_FAILED', 'could not read that video', 422);
  }
}

/** Adds to what is known of a clip. Throws when the clip is gone (deleted meanwhile): it must not come back as a lone sidecar. */
export async function describeClip(dataDir, id, more) {
  const file = `${dataDir}/clips/${id}.json`;
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), ...more }));
}

/** Deletes one clip (mp4 + sidecar). false when it was not there. */
export async function deleteClip(dataDir, id) {
  const gone = await stat(clipPath(dataDir, id)).then(() => true, () => false);
  await rm(clipPath(dataDir, id), { force: true });
  await rm(`${dataDir}/clips/${id}.json`, { force: true });
  await rm(thumbPath(dataDir, id), { force: true });
  await rm(overlayPath(dataDir, id), { force: true });
  await rm(analysisPath(dataDir, id), { force: true });
  await rm(uploadPath(dataDir, id), { force: true });
  return gone;
}

/** Recent clips, newest first: [{clipId, cameraId, startedAt, durationS, sizeBytes, videoStartMs?, fps?, auto?, sessionId?, set?, by?, suggested?, lift?, analysis?: {state, code?}}]. Clips without a sidecar are skipped. [eventId] = every clip of that event, however many. */
export async function listClips(dataDir, { limit = 100, eventId } = {}) {
  const dir = `${dataDir}/clips`, out = [];
  for (const n of await readdir(dir).catch(() => [])) {
    const m = /^([0-9a-f-]{36})\.json$/.exec(n);
    if (!m) continue;
    try {
      const meta = JSON.parse(await readFile(`${dir}/${n}`, 'utf8'));
      if (eventId && meta.lift?.eventId !== eventId) continue;
      const mp4 = await stat(clipPath(dataDir, m[1]));
      const a = await readFile(analysisPath(dataDir, m[1]), 'utf8').then(JSON.parse).catch(() => null);
      out.push({ clipId: m[1], cameraId: meta.cameraId, startedAt: meta.startedAt, durationS: meta.videoS ? Math.round(meta.videoS) : Math.round((meta.endedAt - meta.startedAt) / 1000) + PRE_S, sizeBytes: mp4.size, ...(meta.videoStartMs && { videoStartMs: meta.videoStartMs }), ...(meta.fps && { fps: meta.fps }), ...(meta.auto && { auto: true, sessionId: meta.sessionId }), ...(meta.set && { set: meta.set }), ...((meta.claimedBy ?? meta.set?.by) && { by: meta.claimedBy ?? meta.set.by }), ...(meta.suggested && { suggested: meta.suggested }), ...(meta.lift && { lift: meta.lift }), ...(a && { analysis: { state: a.state, ...(a.code && { code: a.code }) } }) });
    } catch { /* clip or sidecar gone/corrupt: not listed */ }
  }
  return out.sort((a, b) => b.startedAt - a.startedAt).slice(0, eventId ? undefined : limit);
}

/** Clips of an event that were never sent: the only copy of somebody's lift. */
async function unsentLifts(dir, names) {
  const out = new Set();
  for (const n of names) {
    const id = /^([0-9a-f-]{36})\.json$/.exec(n)?.[1];
    if (!id) continue;
    const read = (f) => readFile(`${dir}/${f}`, 'utf8').then(JSON.parse).catch(() => null);
    if ((await read(n))?.lift && (await read(`${id}.upload.json`))?.state !== 'sent') out.add(id);
  }
  return out;
}

/** Deletes everything in data/clips older than [ttlMs] (mp4, sidecar json, leftovers); unsent lifts of an event after 7 days. Returns how many files went. */
export async function sweepClips(dataDir, { ttlMs = CLIP_TTL_MS, now = Date.now() } = {}) {
  const dir = `${dataDir}/clips`;
  let removed = 0;
  const names = await readdir(dir).catch(() => []), unsent = await unsentLifts(dir, names);
  for (const n of names) {
    try {
      if (now - (await stat(`${dir}/${n}`)).mtimeMs > (unsent.has(n.slice(0, 36)) ? Math.max(ttlMs, EVENT_TTL_MS) : ttlMs)) { await rm(`${dir}/${n}`, { force: true }); removed++; }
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
