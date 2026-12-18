import { stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { json } from '../http/respond.mjs';
import { log } from '../logging/log.mjs';

const seen = new Map(); // camera -> last playlist description: one log line per change, and one in 30 requests (a player asks every 2 s)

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
export const delayedRoutes = ({ ringOf, isAuthorized, archive = null }) => async (req, res, u) => {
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
    if (!size) log('warn', 'delayed_segment_missing', { camera: seg[1], file: seg[2] });
    if (!size) return json(res, 404, { code: 'NO_FOOTAGE', message: 'that footage left the buffer' }), true;
    res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': size, 'cache-control': 'no-store' });
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
    return true;
  }
  // Going further back than the ring: while a session is archiving, the playlist comes from the archive (which holds at
  // least what the ring holds) and only covers the last ?back= seconds, so it stays small.
  const back = Number(u.searchParams.get('back')) || 0, from = Number(u.searchParams.get('from')) || 0, camera = list[1]; // from = a frozen view: its footage must not slide away
  // Footage older than the ring can only come from the archive. While a session archives, the archive also serves the moving
  // tail (it holds at least what the ring holds). Once the session is over it is a finished recording: a closed playlist.
  const ring0 = ring?.index.list()[0]?.startMs ?? Infinity, wantStart = from || Date.now() - back * 1000;
  const archived = archive && (from > 0 || back > 0) && await archive.firstMs(camera);
  const useArchive = archived != null && archived !== false && (wantStart < ring0 || (archive.active() && archived <= ring0));
  if (useArchive) {
    const live = archive.active();
    const text = await archive.playlist(camera, wantStart, Infinity, (s) => `/archive/${camera}/${s.name}?token=${token}`, { live });
    const info = { camera, source: 'archive', live, back, from: from || undefined, segments: (text?.match(/#EXTINF/g) ?? []).length, archiveFirstMs: archived, ringFirstMs: ring0 === Infinity ? null : ring0, now: Date.now() };
    const key = `archive|${live}|${from ? 'from' : 'back'}|${info.segments > 0}`;
    if (seen.get(camera)?.key !== key || ++seen.get(camera).n % 30 === 0) { seen.set(camera, { key, n: 0 }); log('info', 'delayed_playlist', info); }
    if (text) return res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', 'cache-control': 'no-store' }).end(text), true;
  }
  if (back > 0 || from > 0) {
    const key = `ring|${back > 0 ? 'back' : 'from'}|${!!ring}`;
    if (seen.get(camera)?.key !== key || ++seen.get(camera).n % 30 === 0) {
      seen.set(camera, { key, n: 0 });
      log('info', 'delayed_playlist', { camera, source: 'ring', back, from: from || undefined, segments: ring?.index.list().length ?? 0, archiveActive: !!archive?.active(), archiveFirstMs: archived || null, ringFirstMs: ring0 === Infinity ? null : ring0, now: Date.now() });
    }
  }
  const body = ring && ringPlaylist(ring.index.list(), (s) => `/delayed/${list[1]}/${s.name}?token=${token}`);
  if (!body) return json(res, 404, { code: 'NO_FOOTAGE', message: 'nothing buffered yet' }), true;
  res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', 'cache-control': 'no-store' }).end(body);
  return true;
};
