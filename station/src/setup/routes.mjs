import { json, readJson } from '../http/respond.mjs';
import { scanRtsp, isLanHost } from './network.mjs';
import { probeCamera } from './probe.mjs';

/** GET /setup/scan (RTSP devices on the LAN), POST /setup/probe (can we read this camera? 200 either way: {ok,code?}). */
export const setupRoutes = ({ isAuthorized }) => async (req, res, u) => {
  if (!u.pathname.startsWith('/setup/')) return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  if (u.pathname === '/setup/scan' && req.method === 'GET') return json(res, 200, await scanRtsp()), true;
  if (u.pathname === '/setup/probe' && req.method === 'POST') {
    const b = await readJson(req);
    if (!b.host || !isLanHost(b.host)) return json(res, 200, { ok: false, code: 'HOST_NOT_ALLOWED', message: `${b.host} is not a local address` }), true;
    return json(res, 200, await probeCamera({ host: b.host, user: b.user ?? '', password: b.password ?? '', port: b.port ?? 554, path: b.path ?? '/stream1' })), true;
  }
  return false;
};
