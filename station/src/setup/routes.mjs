import { json, readJson } from '../http/respond.mjs';
import { scanRtsp, isLanHost } from './network.mjs';
import { probeCamera } from './probe.mjs';
import { grabSnapshot } from './snapshot.mjs';
import { StationError } from '../errors/errors.mjs';

/** GET /setup/scan (RTSP devices on the LAN), POST /setup/probe ({ok,code?}, 200 either way), POST /setup/snapshot (JPEG, or 422 {code}). */
export const setupRoutes = ({ isAuthorized }) => async (req, res, u) => {
  if (!u.pathname.startsWith('/setup/')) return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  if (u.pathname === '/setup/scan' && req.method === 'GET') return json(res, 200, await scanRtsp()), true;
  if (u.pathname === '/setup/probe' && req.method === 'POST') {
    const b = await readJson(req);
    if (!b.host || !isLanHost(b.host)) return json(res, 200, { ok: false, code: 'HOST_NOT_ALLOWED', message: `${b.host} is not a local address` }), true;
    return json(res, 200, await probeCamera({ host: b.host, user: b.user ?? '', password: b.password ?? '', port: b.port ?? 554, path: b.path ?? '/stream1' })), true;
  }
  if (u.pathname === '/setup/snapshot' && req.method === 'POST') {
    const b = await readJson(req);
    if (!b.host || !isLanHost(b.host)) throw new StationError('HOST_NOT_ALLOWED', `${b.host} is not a local address`, 422);
    const r = await grabSnapshot({ host: b.host, user: b.user ?? '', password: b.password ?? '', port: b.port ?? 554, path: b.path ?? '/stream1' });
    if (!r.ok) throw new StationError(r.code, r.message, 422);
    return res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' }).end(r.out), true;
  }
  return false;
};
