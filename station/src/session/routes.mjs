import { createReadStream } from 'node:fs';
import { stat, rm } from 'node:fs/promises';
import { json, readJson } from '../http/respond.mjs';
import { StationError } from '../errors/errors.mjs';
import { listSessions } from './session.mjs';

const ID = /^[a-z0-9-]+$/, NAME = /^[A-Za-z0-9_.-]+$/;

/**
 * GET  /session            {on, id?, startedAt?, cameras?, warnings?}
 * POST /session {on?, cameras?}  start / stop the session (the visible switch); cameras = ids to watch (null = all), remembered
 * GET  /sessions           past sessions with their files
 * GET  /sessions/:id/events.jsonl | /sessions/:id/:camera/:file   the data (token in the query, like clips)
 * DELETE /sessions/:id     not the running one
 */
export const sessionRoutes = ({ dataDir, sessions, isAuthorized }) => async (req, res, u) => {
  const p = u.pathname;
  if (p !== '/session' && !p.startsWith('/sessions')) return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  if (p === '/session') {
    if (req.method === 'GET') return json(res, 200, sessions.info()), true;
    if (req.method === 'POST') {
      const body = await readJson(req);
      if (body.cameras !== undefined) {
        if (body.cameras !== null && !(Array.isArray(body.cameras) && body.cameras.every((c) => typeof c === 'string'))) throw new StationError('UNKNOWN', 'cameras must be a list of ids, or null for all');
        if (body.cameras?.length === 0) throw new StationError('UNKNOWN', 'pick at least one camera');
        await sessions.pick(body.cameras);
        if (body.on === undefined) return json(res, 200, sessions.info()), true;
      }
      if (typeof body.on !== 'boolean') throw new StationError('UNKNOWN', 'on must be true or false');
      return json(res, 200, body.on ? await sessions.start() : await sessions.stop('user')), true;
    }
    return false;
  }
  if (p === '/sessions' && req.method === 'GET') return json(res, 200, await listSessions(dataDir, sessions.activeId())), true;
  const m = /^\/sessions\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(p);
  if (!m || !ID.test(m[1]) || [m[2], m[3]].some((x) => x && !NAME.test(x))) return false;
  if (req.method === 'DELETE' && !m[2]) {
    if (m[1] === sessions.activeId()) throw new StationError('UNKNOWN', 'the session is still running', 409);
    await rm(`${dataDir}/sessions/${m[1]}`, { recursive: true, force: true });
    return json(res, 200, { ok: true }), true;
  }
  if (req.method === 'GET' && m[2]) {
    const file = `${dataDir}/sessions/${m[1]}/${m[2]}${m[3] ? `/${m[3]}` : ''}`;
    try {
      const st = await stat(file);
      if (!st.isFile()) throw new Error('not a file');
      res.writeHead(200, { 'content-type': file.endsWith('.gz') ? 'application/gzip' : 'application/x-ndjson', 'content-length': st.size });
      createReadStream(file).pipe(res);
    } catch { json(res, 404, { code: 'NO_FOOTAGE', message: 'no such session file (expired?)' }); }
    return true;
  }
  return false;
};
