import { json } from '../http/respond.mjs';

/** GET /update: installed vs latest release. POST /update: ask the Pi's updater to install the latest one. */
export const updateRoutes = ({ updates, isAuthorized }) => async (req, res, u) => {
  if (u.pathname !== '/update') return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  if (req.method === 'POST') await updates.request();
  return json(res, 200, await updates.status()), true;
};
