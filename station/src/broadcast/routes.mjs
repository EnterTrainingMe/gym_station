import { json, readJson } from '../http/respond.mjs';
import { StationError } from '../errors/errors.mjs';
import { cleanBy } from '../screen/screen.mjs';

/** GET /broadcast, POST /broadcast {on:true, cameraId, by, watchUrl, targets} | {on:false}. It lives and ends with the session. */
export const broadcastRoutes = ({ broadcast, sessions, manager, isAuthorized }) => async (req, res, u) => {
  if (u.pathname !== '/broadcast') return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  if (req.method === 'GET') return json(res, 200, broadcast.info()), true;
  if (req.method !== 'POST') return false;
  const body = await readJson(req, 128 * 1024); // 32 signed addresses
  if (body.on !== true) return json(res, 200, await broadcast.stop()), true;
  if (!manager.list().some((c) => c.id === body.cameraId)) throw new StationError('UNKNOWN_CAMERA', `unknown cameraId ${body.cameraId}`);
  const watchUrl = typeof body.watchUrl === 'string' && /^https:\/\/[\w./-]{1,200}$/.test(body.watchUrl) ? body.watchUrl : undefined;
  const session = await sessions.start();
  if (!session.on) throw new StationError('UNKNOWN', `the session cannot start: ${session.reason}`, 409);
  return json(res, 200, broadcast.start({ cameraId: body.cameraId, by: cleanBy(body.by), watchUrl, targets: body.targets })), true;
};
