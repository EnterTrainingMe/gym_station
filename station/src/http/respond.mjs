import { StationError, redact } from '../errors/errors.mjs';
import { log } from '../logging/log.mjs';

export const json = (res, status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

export async function readJson(req, limit = 16 * 1024) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new StationError('INVALID_CAMERA', 'body too large', 413); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw new StationError('INVALID_CAMERA', 'invalid JSON'); }
}

/** StationError -> {code,message} with its status; anything else is logged and answered as UNKNOWN (no internals leaked). */
export function sendError(res, e) {
  if (e instanceof StationError) {
    log('warn', 'request_rejected', { code: e.code, message: e.message });
    return json(res, e.status, { code: e.code, message: redact(e.message) });
  }
  log('error', 'request_failed', { message: e?.message, stack: e?.stack });
  return json(res, 500, { code: 'UNKNOWN', message: 'unexpected station error, see /diagnostics' });
}
