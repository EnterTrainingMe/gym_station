import { stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { json, readJson, sendError } from '../http/respond.mjs';
import { clipPath, listClips, deleteClip, describeClip, thumbnail, overlayPath, overlayOf, importClip } from './clips.mjs';
import { cleanBy } from '../screen/screen.mjs';
import { StationError } from '../errors/errors.mjs';
import { saveChoice } from './selections.mjs';
import { log } from '../logging/log.mjs';

export const clipRoutes = ({ dataDir, isAuthorized, onOverlay = () => {}, analysis = null, uploads = null, onClaim = () => {} }) => async (req, res, u) => {
  if (u.pathname === '/clips' && req.method === 'GET') {
    if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
    const eventId = Number(u.searchParams.get('event')) || undefined;
    const clips = await listClips(dataDir, { eventId });
    // Where each lift of the event stands on its way to the video storage.
    return json(res, 200, eventId && uploads ? await Promise.all(clips.map(async (c) => ({ ...c, upload: await uploads.stateOf(c.clipId) }))) : clips), true;
  }
  if (u.pathname === '/clips/import' && req.method === 'POST') {
    if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
    try { json(res, 201, { clipId: await importClip(dataDir, req) }); } catch (e) { sendError(res, e); }
    return true;
  }
  const m = /^\/clips\/([0-9a-f-]{36})\.mp4$/.exec(u.pathname);
  const del = /^\/clips\/([0-9a-f-]{36})$/.exec(u.pathname);
  const jpg = /^\/clips\/([0-9a-f-]{36})\.jpg$/.exec(u.pathname);
  const over = /^\/clips\/([0-9a-f-]{36})\/overlay$/.exec(u.pathname);
  const measure = req.method === 'POST' && /^\/clips\/([0-9a-f-]{36})\/analyze$/.exec(u.pathname);
  const send = req.method === 'POST' && uploads && /^\/clips\/([0-9a-f-]{36})\/upload$/.exec(u.pathname);
  const chose = req.method === 'POST' && /^\/clips\/([0-9a-f-]{36})\/selection$/.exec(u.pathname);
  const claim = req.method === 'POST' && /^\/clips\/([0-9a-f-]{36})\/claim$/.exec(u.pathname);
  if (!m && !del && !jpg && !over && !measure && !send && !chose && !claim) return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  if (claim) { // "this is me": the clip belongs to whoever says so last
    try {
      const by = cleanBy((await readJson(req)).by);
      if (!by) throw new StationError('UNKNOWN', 'by {id, name} is required');
      await describeClip(dataDir, claim[1], { claimedBy: by }).catch((e) => { throw e.code === 'ENOENT' ? new StationError('NO_FOOTAGE', 'clip not found (expired?)', 404) : e; });
      onClaim(claim[1]);
      json(res, 200, { ok: true });
    } catch (e) { sendError(res, e); }
    return true;
  }
  if (chose) {
    try { json(res, 200, { ok: await saveChoice(dataDir, chose[1], await readJson(req)) }); } catch (e) { sendError(res, e); }
    return true;
  }
  if (send) {
    try { await uploads.enqueue(send[1], await readJson(req)); json(res, 202, { ok: true }); } catch (e) { sendError(res, e); }
    return true;
  }
  if (measure) { // Measure / retry: replaces whatever was measured before, the phone's result included
    if (!analysis) return json(res, 503, { code: 'ANALYSIS_UNAVAILABLE', message: 'this station does not measure' }), true;
    if (!(await stat(clipPath(dataDir, measure[1])).catch(() => null))) return json(res, 404, { code: 'NO_FOOTAGE', message: 'clip not found (expired?)' }), true;
    analysis.enqueue(measure[1], { force: true });
    return json(res, 202, { ok: true }), true;
  }
  if (over) {
    const id = over[1];
    const gone = () => json(res, 404, { code: 'NO_FOOTAGE', message: 'clip not found (expired?)' });
    if (req.method === 'PUT') {
      const body = await readJson(req, 1024 * 1024);
      if (!(await stat(clipPath(dataDir, id)).catch(() => null))) return gone(), true;
      await writeFile(overlayPath(dataDir, id), JSON.stringify({ ...body, source: 'phone', savedAt: Date.now() })); // the phone's result wins over the station's
      onOverlay(id);
      return json(res, 200, { ok: true }), true;
    }
    const body = await overlayOf(dataDir, id);
    body ? json(res, 200, body) : gone();
    return true;
  }
  if (del && req.method === 'DELETE') {
    const existed = await deleteClip(dataDir, del[1]);
    log('info', 'clip_deleted', { clipId: del[1], existed }); // a recording that is not there any more: asked by a phone
    return json(res, 200, { ok: true, existed }), true;
  }
  if (jpg) {
    try {
      const file = await thumbnail(dataDir, jpg[1]);
      const { size } = await stat(file);
      res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': size, 'cache-control': 'max-age=86400' });
      createReadStream(file).pipe(res);
    } catch { json(res, 404, { code: 'NO_FOOTAGE', message: 'clip not found (expired?)' }); }
    return true;
  }
  if (!m) return false;
  const f = clipPath(dataDir, m[1]);
  try {
    const { size } = await stat(f);
    // Byte ranges: without them the browser cannot seek (pause/rewind/frame step on the Pi screen).
    const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (!r || (!r[1] && !r[2])) {
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': size, 'accept-ranges': 'bytes' });
      createReadStream(f).pipe(res);
    } else {
      const start = r[1] ? Number(r[1]) : Math.max(0, size - Number(r[2]));
      const end = r[1] && r[2] ? Math.min(Number(r[2]), size - 1) : size - 1;
      if (start > end) return res.writeHead(416, { 'content-range': `bytes */${size}` }).end(), true;
      res.writeHead(206, { 'content-type': 'video/mp4', 'content-length': end - start + 1, 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${size}` });
      createReadStream(f, { start, end }).pipe(res);
    }
  } catch { json(res, 404, { code: 'NO_FOOTAGE', message: 'clip not found (expired?)' }); }
  return true;
};
