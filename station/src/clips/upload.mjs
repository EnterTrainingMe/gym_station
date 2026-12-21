import { createReadStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:https';
import { pipeline } from 'node:stream/promises';
import { StationError, redact } from '../errors/errors.mjs';
import { log } from '../logging/log.mjs';
import { clipPath, uploadPath } from './clips.mjs';

const HOST = '.r2.cloudflarestorage.com'; // our video storage and nothing else: the phone's address is not trusted further
const HEADERS = ['content-type', 'cache-control'];
const IDLE_MS = 60_000;

/** The address the phone got from the API, or an error: a station must not be a way to send files anywhere. */
export function checkTarget({ uploadUrl, headers } = {}) {
  let url = null;
  try { url = new URL(uploadUrl); } catch { /* refused below */ }
  if (url?.protocol !== 'https:' || url.port || url.username || !url.hostname.endsWith(HOST)) throw new StationError('HOST_NOT_ALLOWED', 'not the video storage');
  return { url, headers: Object.fromEntries(Object.entries(headers ?? {}).filter(([k, v]) => HEADERS.includes(k.toLowerCase()) && typeof v === 'string')) };
}

/** PUT with an exact length (the storage refuses a chunked body). */
export async function putFile({ url, headers }, file) {
  const { size } = await stat(file);
  const req = request(url, { method: 'PUT', headers: { ...headers, 'content-length': size } });
  req.setTimeout(IDLE_MS, () => req.destroy(new Error('no progress for 60 s')));
  const answered = new Promise((resolve, reject) => { req.on('response', (r) => { r.resume(); resolve(r.statusCode); }); req.on('error', reject); });
  answered.catch(() => {}); // the pipeline below fails first
  await pipeline(createReadStream(file), req);
  const status = await answered;
  if (status < 200 || status > 299) throw new Error(`storage answered ${status}`);
}

/**
 * Sends clips to the video storage, one at a time (the venue's upload is slow and the Pi has other work). The result is kept
 * next to the clip; what was still waiting when the station stopped has no state: the phone asks again.
 */
export function createUploads({ dataDir, broadcast = () => {}, put = putFile }) {
  const waiting = new Map(); // clipId -> 'queued' | 'sending'
  let chain = Promise.resolve();
  const tell = (clipId, state) => broadcast({ type: 'upload', clipId, state });

  async function send(clipId, target) {
    waiting.set(clipId, 'sending');
    tell(clipId, 'sending');
    let state = 'sent';
    try { await put(target, clipPath(dataDir, clipId)); }
    catch (e) { state = 'failed'; log('warn', 'upload_failed', { clipId, message: redact(e.message) }); } // never the address: it is signed
    await writeFile(uploadPath(dataDir, clipId), JSON.stringify({ state, at: Date.now() })).catch(() => {});
    waiting.delete(clipId);
    tell(clipId, state);
  }

  return {
    /** Queues the clip; asking again while it waits or is being sent changes nothing. */
    async enqueue(clipId, body) {
      const target = checkTarget(body);
      if (!(await stat(clipPath(dataDir, clipId)).catch(() => null))) throw new StationError('NO_FOOTAGE', 'clip not found (expired?)', 404);
      if (waiting.has(clipId)) return;
      waiting.set(clipId, 'queued');
      tell(clipId, 'queued');
      chain = chain.then(() => send(clipId, target));
    },
    stateOf: async (clipId) => waiting.get(clipId) ?? (await readFile(uploadPath(dataDir, clipId), 'utf8').then((t) => JSON.parse(t).state, () => undefined)),
    idle: () => chain,
  };
}
