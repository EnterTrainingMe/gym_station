import { statfs } from 'node:fs/promises';
import { json } from '../http/respond.mjs';
import { recentLogs } from '../logging/log.mjs';
import { networkInfo } from '../setup/network.mjs';

const startedAt = Date.now();

/** GET /ping (public: lets the phone tell "station not reachable" from "wrong token"), GET /diagnostics (auth). */
export const diagnosticsRoutes = ({ dataDir, manager, isAuthorized, version, display = () => null, analysis = () => null }) => async (req, res, u) => {
  if (u.pathname === '/ping') {
    const fs = await statfs(dataDir).catch(() => null); // freePct: the screen's storage hint
    return json(res, 200, { name: 'gym-station', version, cameras: manager.list().length, ...(fs?.blocks && { freePct: Math.floor((fs.bavail / fs.blocks) * 100) }) }), true;
  }
  if (u.pathname === '/network') { // which network the station is on (the phone shows it to tell "wrong Wi-Fi" from "station down")
    if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
    return json(res, 200, (await networkInfo()) ?? { type: 'none' }), true;
  }
  if (u.pathname !== '/diagnostics') return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  return json(res, 200, { version, uptimeS: Math.round((Date.now() - startedAt) / 1000), cameras: (await manager.statuses()).map((c) => ({ ...c, buffer: manager.ring(c.id)?.stats() })), display: display(), analysis: analysis(), recent: await recentLogs(80) }), true;
};
