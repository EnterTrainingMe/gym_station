import { json, readJson } from '../http/respond.mjs';
import { isLoopback } from '../http/auth.mjs';
import { StationError } from '../errors/errors.mjs';
import { pairingInfo } from './pairing.mjs';
import { makeCodeGuard } from './codeGuard.mjs';

/**
 * GET /pair/info: the QR + token + 5-digit code, ONLY for the Pi's own screen (loopback). Seeing the screen is the proof you own the box.
 * POST /pair/code {code}: the phone swaps the code someone read off that screen for the token (no token needed: that is the point).
 */
export const pairRoutes = ({ port, token, code, hostOverride, guard = makeCodeGuard(code) }) => async (req, res, u) => {
  if (u.pathname === '/pair/info') {
    if (!isLoopback(req)) return json(res, 403, { code: 'UNAUTHORIZED', message: 'pairing info is only served to the Pi itself' }), true;
    return json(res, 200, { ...(await pairingInfo({ port, token, hostOverride })), code }), true;
  }
  if (u.pathname === '/pair/code' && req.method === 'POST') {
    const verdict = guard((await readJson(req)).code);
    if (verdict === 'locked') throw new StationError('RATE_LIMITED', 'too many wrong codes, wait a minute', 429);
    if (verdict === 'wrong') throw new StationError('UNAUTHORIZED', 'wrong code', 401);
    return json(res, 200, { token }), true;
  }
  return false;
};
