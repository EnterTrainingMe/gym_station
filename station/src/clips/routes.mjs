import { stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { json } from '../http/respond.mjs';
import { clipPath } from './clips.mjs';

export const clipRoutes = ({ dataDir, isAuthorized }) => async (req, res, u) => {
  const m = /^\/clips\/([0-9a-f-]{36})\.mp4$/.exec(u.pathname);
  if (!m) return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  const f = clipPath(dataDir, m[1]);
  try {
    const s = await stat(f);
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': s.size });
    createReadStream(f).pipe(res);
  } catch { json(res, 404, { code: 'NO_FOOTAGE', message: 'clip not found (expired?)' }); }
  return true;
};
