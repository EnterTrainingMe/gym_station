import { json } from '../http/respond.mjs';
import { isLoopback } from '../http/auth.mjs';
import { pairingInfo } from './pairing.mjs';

/** GET /pair/info: the QR + token, ONLY for the Pi's own screen (loopback). Seeing the screen is the proof you own the box. */
export const pairRoutes = ({ port, token, hostOverride }) => async (req, res, u) => {
  if (u.pathname !== '/pair/info') return false;
  if (!isLoopback(req)) return json(res, 403, { code: 'UNAUTHORIZED', message: 'pairing info is only served to the Pi itself' }), true;
  return json(res, 200, await pairingInfo({ port, token, hostOverride })), true;
};
