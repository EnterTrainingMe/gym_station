import { json, readJson } from '../http/respond.mjs';

/** GET /update: installed vs latest release + the releases that can be installed. POST /update {version?}: ask the Pi's updater to install the latest one, or that exact release (older = go back). */
export const updateRoutes = ({ updates, isAuthorized }) => async (req, res, u) => {
  if (u.pathname !== '/update') return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  if (req.method === 'POST') await updates.request((await readJson(req)).version);
  return json(res, 200, await updates.status()), true;
};
