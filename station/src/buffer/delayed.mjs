import { readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { SEG, segStart } from './segments.mjs';
import { bufferDir } from './ringBuffer.mjs';
import { json } from '../http/respond.mjs';

export const MAX_DELAY_S = 150; // the ring keeps 180 s (ringBuffer.mjs KEEP_S); the rest is margin for the sweeper
const WINDOW = 8; // segments in the playlist (the player stays ~3 behind the end: keep room for it)

/**
 * A live HLS playlist that ends [delayS] seconds in the past, built from the ring buffer's wall-clock segments
 * (copy codec: nothing is re-encoded or stored twice). Null when nothing that old is buffered yet.
 */
export function delayedPlaylist(names, nowS, delayS, segUrl) {
  const edge = nowS - delayS;
  const starts = names.map(segStart).filter((n) => !Number.isNaN(n)).sort((a, b) => a - b);
  // Copy codec: a segment only ends at a keyframe, so it may be longer than SEG. It is finished only once the NEXT one
  // has started (before the edge): serving the one still being written cut frames and blacked the picture out.
  const done = starts.filter((s, i) => starts[i + 1] <= edge).slice(-WINDOW);
  if (!done.length) return null;
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${SEG + 4}`, `#EXT-X-MEDIA-SEQUENCE:${done[0]}`];
  done.forEach((s, i) => {
    const next = starts[starts.indexOf(s) + 1];
    const gap = next - s > SEG + 4; // ffmpeg restarted in between: footage is missing there, tell the player
    lines.push(`#EXTINF:${(gap ? SEG : next - s).toFixed(3)},`, segUrl(s));
    if (gap) lines.push('#EXT-X-DISCONTINUITY');
  });
  return lines.join('\n') + '\n';
}

/** GET /delayed/:camera.m3u8?delay=N and GET /delayed/:camera/seg_<epoch>.ts (token in the query, like clips). */
export const delayedRoutes = ({ dataDir, isAuthorized }) => async (req, res, u) => {
  const list = /^\/delayed\/([a-z0-9_-]+)\.m3u8$/.exec(u.pathname);
  const seg = /^\/delayed\/([a-z0-9_-]+)\/(seg_\d+\.ts)$/.exec(u.pathname);
  if (!list && !seg) return false;
  if (req.method !== 'GET') return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  const token = encodeURIComponent(u.searchParams.get('token') ?? '');
  if (seg) {
    res.writeHead(200, { 'content-type': 'video/mp2t', 'cache-control': 'no-store' });
    const stream = createReadStream(`${bufferDir(dataDir, seg[1])}/${seg[2]}`);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
    return true;
  }
  const delay = Math.min(Math.max(Math.round(Number(u.searchParams.get('delay'))) || 0, 0), MAX_DELAY_S);
  const names = await readdir(bufferDir(dataDir, list[1])).catch(() => []);
  const body = delayedPlaylist(names, Date.now() / 1000, delay, (s) => `/delayed/${list[1]}/seg_${s}.ts?token=${token}`);
  if (!body) return json(res, 404, { code: 'NO_FOOTAGE', message: 'nothing buffered that far back yet' }), true;
  res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', 'cache-control': 'no-store' }).end(body);
  return true;
};
