import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve, extname } from 'node:path';

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

// Display files are public (no secrets in them); every data endpoint is token-gated.
export const staticRoutes = ({ displayDir }) => {
  const root = resolve(displayDir);
  return async (req, res, u) => {
    const file = resolve(root, '.' + (u.pathname === '/' ? '/index.html' : u.pathname));
    if (!file.startsWith(root + '/')) return res.writeHead(404).end(), true;
    try {
      const s = await stat(file);
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'content-length': s.size });
      createReadStream(file).pipe(res);
    } catch { res.writeHead(404).end(); }
    return true;
  };
};
