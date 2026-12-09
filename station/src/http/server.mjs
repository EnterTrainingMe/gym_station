import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { publicCamera } from '../cameras/cameras.mjs';
import { clipPath } from '../clips/clips.mjs';

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

export function createServer({ token, dataDir, cameras, displayDir }) {
  const isAuthorized = (u) => u.searchParams.get('token') === token;
  const root = resolve(displayDir);

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/cameras') {
      if (!isAuthorized(u)) return res.writeHead(401).end();
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(cameras.map(publicCamera)));
    }
    const clip = /^\/clips\/([0-9a-f-]{36})\.mp4$/.exec(u.pathname);
    if (clip) {
      if (!isAuthorized(u)) return res.writeHead(401).end();
      return sendFile(res, clipPath(dataDir, clip[1]), 'video/mp4');
    }
    // Display files are public (no secrets in them); the data endpoints above are not.
    const file = resolve(root, '.' + (u.pathname === '/' ? '/index.html' : u.pathname));
    if (!file.startsWith(root + '/')) return res.writeHead(404).end();
    return sendFile(res, file, MIME[extname(file)] ?? 'application/octet-stream');
  });
  return { server, isAuthorized };
}

async function sendFile(res, path, type) {
  try {
    const s = await stat(path);
    res.writeHead(200, { 'content-type': type, 'content-length': s.size });
    createReadStream(path).pipe(res);
  } catch { res.writeHead(404).end(); }
}
