import { json, readJson } from '../http/respond.mjs';
import { grabFrame } from '../live/go2rtc.mjs';
import { StationError } from '../errors/errors.mjs';

/** GET /cameras (with status), POST /cameras (probes first), DELETE /cameras/:id, GET /cameras/:id/snapshot (JPEG, the phone's live preview). */
export const cameraRoutes = ({ manager, isAuthorized, onChanged }) => async (req, res, u) => {
  const del = /^\/cameras\/([a-z0-9_-]+)$/.exec(u.pathname);
  const snap = /^\/cameras\/([a-z0-9_-]+)\/snapshot$/.exec(u.pathname);
  if (u.pathname !== '/cameras' && !del && !snap) return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  if (snap && req.method === 'GET') {
    if (!manager.list().some((c) => c.id === snap[1])) throw new StationError('UNKNOWN_CAMERA', `unknown camera ${snap[1]}`, 404);
    return res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' }).end(await grabFrame(snap[1])), true;
  }
  if (req.method === 'GET') return json(res, 200, await manager.statuses()), true;
  if (req.method === 'POST') {
    const c = await manager.add(await readJson(req));
    onChanged();
    return json(res, 201, { id: c.id, name: c.name }), true;
  }
  if (req.method === 'DELETE' && del) {
    await manager.remove(del[1]);
    onChanged();
    return json(res, 200, { ok: true }), true;
  }
  return false;
};
