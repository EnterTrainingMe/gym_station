import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { json, readJson, sendError } from '../http/respond.mjs';
import { archiveDir } from './archive.mjs';
import { activityOf } from './activity.mjs';
import { log } from '../logging/log.mjs';

/**
 * POST /archive/clip {cameraId,fromMs,toMs}  cuts that range (+2 s before) out of the archive into a normal clip: {clipId}. At most 5 min.
 * GET /archive                                  {cameras: {id: {fromMs, toMs, spans:[{fromMs,toMs}]}}} what can be replayed (today's session footage)
 * GET /archive/activity?camera=                {fromMs,toMs,bucketMs,levels:[0..100],peaks:[epoch ms]} motion per 20 s since the archive starts (timeline bars, jump to a peak)
 * GET /archive/:camera.m3u8?from=&to=           VOD playlist for that wall-clock range (epoch ms; default: everything)
 * GET /archive/:camera/thumb/:ms.jpg            frame at that moment (10 s grid), for the timeline
 * GET /archive/:camera/<start>_<dur>.ts         a segment (token in the query, like clips)
 */
export const MAX_CLIP_MS = 5 * 60_000;

export const archiveRoutes = ({ dataDir, archive, isAuthorized, cut = null, now = Date.now }) => async (req, res, u) => {
  if (req.method === 'POST' && u.pathname === '/archive/clip') {
    if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
    const { cameraId, fromMs, toMs } = await readJson(req);
    log('info', 'archive_clip_request', { cameraId, fromMs, toMs, durationS: (toMs - fromMs) / 1000 });
    if (!cut || !/^[a-z0-9_-]+$/.test(cameraId ?? '') || !(toMs > fromMs) || toMs - fromMs > MAX_CLIP_MS || toMs > now() + 1000) {
      log('warn', 'archive_clip_refused', { cameraId, fromMs, toMs });
      return json(res, 400, { code: 'UNKNOWN', message: `a clip is cut from a start before its end, at most ${MAX_CLIP_MS / 60000} min` }), true;
    }
    try {
      const clipId = await cut(cameraId, Math.round(fromMs), Math.round(toMs));
      log('info', 'archive_clip_cut', { cameraId, clipId });
      json(res, 201, { clipId });
    } catch (e) { log('error', 'archive_clip_failed', { cameraId, code: e.code, message: e.message }); sendError(res, e); }
    return true;
  }
  if (req.method !== 'GET' || !u.pathname.startsWith('/archive')) return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  const sendFile = async (file, type) => {
    const st = await stat(file).catch(() => null);
    if (!st) log('warn', 'archive_file_missing', { file: file.split('/').slice(-2).join('/') });
    if (!st) return json(res, 404, { code: 'NO_FOOTAGE', message: 'that footage is not in the archive (before midnight, or no session)' }), true;
    res.writeHead(200, { 'content-type': type, 'content-length': st.size, 'cache-control': 'private, max-age=3600' });
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
    return true;
  };
  if (u.pathname === '/archive') return json(res, 200, { cameras: await archive.overview() }), true;
  if (u.pathname === '/archive/activity') {
    const camera = u.searchParams.get('camera') ?? '';
    const fromMs = /^[a-z0-9_-]+$/.test(camera) ? await archive.firstMs(camera) : null;
    if (fromMs === null) log('warn', 'archive_activity_empty', { camera });
    if (fromMs === null) return json(res, 404, { code: 'NO_FOOTAGE', message: 'nothing archived for that camera' }), true;
    return json(res, 200, await activityOf({ dataDir, cameraId: camera, fromMs, toMs: now() })), true;
  }
  const list = /^\/archive\/([a-z0-9_-]+)\.m3u8$/.exec(u.pathname);
  if (list) {
    const from = Number(u.searchParams.get('from') ?? 0), to = Number(u.searchParams.get('to') ?? Number.MAX_SAFE_INTEGER);
    const token = encodeURIComponent(u.searchParams.get('token') ?? '');
    log('info', 'archive_playlist', { camera: list[1], from, to });
    const body = await archive.playlist(list[1], from, to, (s) => `/archive/${list[1]}/${s.name}?token=${token}`);
    if (!body) return json(res, 404, { code: 'NO_FOOTAGE', message: 'nothing archived for that range' }), true;
    res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', 'cache-control': 'no-store' }).end(body);
    return true;
  }
  const thumb = /^\/archive\/([a-z0-9_-]+)\/thumb\/(\d{1,15})\.jpg$/.exec(u.pathname);
  if (thumb) {
    const file = await archive.thumbnail(thumb[1], Number(thumb[2])).catch((e) => { log('warn', 'archive_thumb_failed', { camera: thumb[1], at: thumb[2], message: e.message }); return null; });
    return file ? sendFile(file, 'image/jpeg') : (json(res, 404, { code: 'NO_FOOTAGE', message: 'no footage at that moment' }), true);
  }
  const seg = /^\/archive\/([a-z0-9_-]+)\/(\d+_\d+\.ts)$/.exec(u.pathname);
  if (seg) return sendFile(`${archiveDir(dataDir, seg[1])}/${seg[2]}`, 'video/mp2t');
  return false;
};
