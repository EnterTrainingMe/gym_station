import { stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { json } from '../http/respond.mjs';

/**
 * The whole ring as a live HLS playlist (copy codec: nothing is re-encoded or stored twice). The player chooses how far
 * behind it plays from the dates (display/live/delayedPlayer.js), so changing the delay is only a seek.
 * Null when nothing is buffered yet.
 */
export function ringPlaylist(segs, segUrl) {
  if (!segs.length) return null;
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...segs.map((s) => s.durS)))}`,
    `#EXT-X-MEDIA-SEQUENCE:${segs[0].seq}`, `#EXT-X-DISCONTINUITY-SEQUENCE:${segs[0].run}`];
  segs.forEach((s, i) => {
    for (let r = segs[i - 1]?.run ?? s.run; r < s.run; r++) lines.push('#EXT-X-DISCONTINUITY'); // ffmpeg restarted: media time starts over
    lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(s.startMs).toISOString()}`, `#EXTINF:${s.durS.toFixed(3)},`, segUrl(s));
  });
  return lines.join('\n') + '\n';
}

/** GET /delayed/:camera.m3u8 and GET /delayed/:camera/seg_<run>_<n>.ts (token in the query, like clips). */
export const delayedRoutes = ({ ringOf, isAuthorized }) => async (req, res, u) => {
  const list = /^\/delayed\/([a-z0-9_-]+)\.m3u8$/.exec(u.pathname);
  const seg = /^\/delayed\/([a-z0-9_-]+)\/(seg_\d+_\d+\.ts)$/.exec(u.pathname);
  if (!list && !seg) return false;
  if (req.method !== 'GET') return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  const token = encodeURIComponent(u.searchParams.get('token') ?? '');
  const ring = ringOf((list ?? seg)[1]);
  if (seg) {
    const file = ring && `${ring.dir}/${seg[2]}`;
    const size = file && await stat(file).then((s) => s.size, () => null);
    if (!size) return json(res, 404, { code: 'NO_FOOTAGE', message: 'that footage left the buffer' }), true;
    res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': size, 'cache-control': 'no-store' });
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
    return true;
  }
  const body = ring && ringPlaylist(ring.index.list(), (s) => `/delayed/${list[1]}/${s.name}?token=${token}`);
  if (!body) return json(res, 404, { code: 'NO_FOOTAGE', message: 'nothing buffered yet' }), true;
  res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', 'cache-control': 'no-store' }).end(body);
  return true;
};
