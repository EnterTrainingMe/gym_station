import { json, readJson } from '../http/respond.mjs';
import { StationError } from '../errors/errors.mjs';
import { LIFTS } from './coach.mjs';

/** GET /live {lift: auto|off|bench|squat|deadlift, cue, counting: [{cameraId, lift, reps, phase, armed}]}, POST /live {lift?, cue?}. */
export const liveRoutes = ({ coach, isAuthorized }) => async (req, res, u) => {
  if (u.pathname !== '/live') return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  if (req.method === 'POST') {
    const b = await readJson(req);
    if (b.lift !== undefined && !['auto', 'off', ...LIFTS].includes(b.lift)) throw new StationError('UNKNOWN', 'lift must be auto, off, bench, squat or deadlift');
    await coach.update({ ...(b.lift !== undefined && { lift: b.lift }), ...(typeof b.cue === 'boolean' && { cue: b.cue }) });
  } else if (req.method !== 'GET') return false;
  return json(res, 200, { ...coach.get(), counting: coach.snapshot() }), true;
};
