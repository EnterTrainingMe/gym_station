import { stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { json } from '../http/respond.mjs';
import { clipPath, listClips, deleteClip } from './clips.mjs';

export const clipRoutes = ({ dataDir, isAuthorized }) => async (req, res, u) => {
  if (u.pathname === '/clips' && req.method === 'GET') {
    if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
    return json(res, 200, await listClips(dataDir)), true;
  }
  const m = /^\/clips\/([0-9a-f-]{36})\.mp4$/.exec(u.pathname);
  const del = /^\/clips\/([0-9a-f-]{36})$/.exec(u.pathname);
  if (!m && !del) return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  if (del && req.method === 'DELETE') return json(res, 200, { ok: true, existed: await deleteClip(dataDir, del[1]) }), true;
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
