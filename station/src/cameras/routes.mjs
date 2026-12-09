import { json, readJson } from '../http/respond.mjs';

/** GET /cameras (with status), POST /cameras (probes first), DELETE /cameras/:id. */
export const cameraRoutes = ({ manager, isAuthorized, onChanged }) => async (req, res, u) => {
  const del = /^\/cameras\/([a-z0-9_-]+)$/.exec(u.pathname);
  if (u.pathname !== '/cameras' && !del) return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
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
