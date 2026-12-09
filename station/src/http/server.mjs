import http from 'node:http';
import { sendError } from './respond.mjs';

/** Each feature contributes a handler (req,res,url) => true when it answered; static files go last. */
export function createServer(handlers) {
  return http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://x');
      for (const h of handlers) if (await h(req, res, u)) return;
      res.writeHead(404).end();
    } catch (e) { sendError(res, e); }
  });
}
