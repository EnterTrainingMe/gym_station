import { link, copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { log } from '../logging/log.mjs';

// The session archive: while a session runs, every finished ring segment is hard-linked (no second copy on disk) into
// archive/<camera>/<startMs>_<durMs>.ts, so it outlives the 3-minute ring. The names ARE the index (readdir is enough).
// Everything before the last local midnight is deleted: "today only".
const NAME = /^(\d+)_(\d+)\.ts$/;
const GAP_MS = 1500;       // a hole bigger than this between two segments is a hole in the footage
const HIDE_BEFORE_MS = 10_000; // the athlete walks to the bar before the call
const THUMB_STEP_MS = 10_000;

export const midnightOf = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
export const archiveDir = (dataDir, cameraId) => `${dataDir}/archive/${cameraId}`;

/** [{name, startMs, endMs}] from file names, oldest first. */
export const parseNames = (names) => names.map((n) => NAME.exec(n)).filter(Boolean)
  .map((m) => ({ name: m[0], startMs: +m[1], endMs: +m[1] + +m[2] })).sort((a, b) => a.startMs - b.startMs);

/** Contiguous spans of footage: [{fromMs, toMs}]. The timeline shows what can be replayed. */
export function spansOf(segs) {
  const out = [];
  for (const s of segs) {
    const last = out.at(-1);
    if (last && s.startMs - last.toMs <= GAP_MS) last.toMs = Math.max(last.toMs, s.endMs);
    else out.push({ fromMs: s.startMs, toMs: s.endMs });
  }
  return out;
}

export function createArchive({ dataDir, now = Date.now, ffmpeg = 'ffmpeg' }) {
  let enabled = () => false;
  const hidden = []; // [{from, to}]: moments nobody may replay (an athlete who refused to be filmed)
  let thumbChain = Promise.resolve(); // one ffmpeg at a time: the Pi has other work

  /** Called with every finished ring segment (the ring's own file path and index entry). */
  async function offer(cameraId, path, seg) {
    if (!enabled(cameraId) || !seg) return;
    if (hidden.some((h) => seg.startMs < h.to && seg.startMs + seg.durS * 1000 > h.from)) return;
    const dir = archiveDir(dataDir, cameraId);
    try {
      await mkdir(dir, { recursive: true });
      const to = `${dir}/${seg.startMs}_${Math.round(seg.durS * 1000)}.ts`;
      await link(path, to).catch((e) => (e.code === 'EXDEV' ? copyFile(path, to) : e.code === 'EEXIST' ? null : Promise.reject(e)));
    } catch (e) { log('warn', 'archive_failed', { cameraId, message: e.message }); }
  }

  /** From now on nothing is archived, on any camera, until [show]; the last seconds are deleted too. */
  async function hide() {
    const range = { from: now() - HIDE_BEFORE_MS, to: Infinity };
    hidden.push(range);
    for (const cam of await readdir(`${dataDir}/archive`).catch(() => [])) {
      const dir = archiveDir(dataDir, cam);
      for (const s of await segments(cam)) if (s.endMs > range.from) await rm(`${dir}/${s.name}`, { force: true });
      for (const t of await readdir(`${dir}/thumbs`).catch(() => [])) if (parseInt(t, 10) + THUMB_STEP_MS > range.from) await rm(`${dir}/thumbs/${t}`, { force: true });
    }
  }
  const show = () => { for (const h of hidden) h.to = Math.min(h.to, now()); hidden.splice(0, hidden.length - 3); };

  async function segments(cameraId) { return parseNames(await readdir(archiveDir(dataDir, cameraId)).catch(() => [])); }

  async function overview() {
    const out = {};
    for (const cam of await readdir(`${dataDir}/archive`).catch(() => [])) {
      const spans = spansOf(await segments(cam));
      if (spans.length) out[cam] = { fromMs: spans[0].fromMs, toMs: spans.at(-1).toMs, spans };
    }
    return out;
  }

  /** Deletes what ended before this morning's midnight (and its thumbnails). Returns the number of files removed. */
  async function sweep(at = now()) {
    const limit = midnightOf(at);
    let removed = 0;
    for (const cam of await readdir(`${dataDir}/archive`).catch(() => [])) {
      const dir = archiveDir(dataDir, cam);
      for (const s of await segments(cam)) if (s.endMs < limit) { await rm(`${dir}/${s.name}`, { force: true }); removed++; }
      for (const t of await readdir(`${dir}/thumbs`).catch(() => [])) if (parseInt(t, 10) < limit) { await rm(`${dir}/thumbs/${t}`, { force: true }); removed++; }
    }
    return removed;
  }

  /** Frees [bytes] by deleting the oldest archived segments of every camera (thumbnails go with them). Returns the bytes freed. */
  async function trim(bytes) {
    const all = [];
    for (const cam of await readdir(`${dataDir}/archive`).catch(() => [])) for (const s of await segments(cam)) all.push({ ...s, cam });
    let freed = 0;
    for (const s of all.sort((a, b) => a.startMs - b.startMs)) {
      if (freed >= bytes) break;
      const dir = archiveDir(dataDir, s.cam), size = (await stat(`${dir}/${s.name}`).catch(() => null))?.size ?? 0;
      await rm(`${dir}/${s.name}`, { force: true });
      await rm(`${dir}/thumbs/${Math.floor(s.startMs / THUMB_STEP_MS) * THUMB_STEP_MS}.jpg`, { force: true });
      freed += size;
    }
    return freed;
  }

  /** JPEG of the frame at (the 10 s grid point of) [atMs]; null when no footage covers it. Cached next to the segments. */
  async function thumbnail(cameraId, atMs) {
    const grid = Math.floor(atMs / THUMB_STEP_MS) * THUMB_STEP_MS;
    const seg = (await segments(cameraId)).find((s) => s.startMs <= grid + 1 && s.endMs > grid);
    if (!seg) return null;
    const dir = archiveDir(dataDir, cameraId), file = `${dir}/thumbs/${grid}.jpg`;
    if (await stat(file).then(() => true, () => false)) return file;
    const run = thumbChain.then(async () => {
      await mkdir(`${dir}/thumbs`, { recursive: true });
      await new Promise((resolve, reject) => {
        const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', `${dir}/${seg.name}`, '-ss', String(Math.max(0, (grid - seg.startMs) / 1000)), // after -i: a camera's stream starts at a large timestamp and an input seek then finds nothing
          '-frames:v', '1', '-vf', 'scale=240:-2', '-q:v', '5', file], { stdio: 'ignore' });
        p.on('error', reject);
        p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg exit ${c}`))));
      });
    });
    thumbChain = run.catch(() => {});
    await run;
    if (!(await stat(file).then(() => true, () => false))) throw new Error('ffmpeg produced no frame');
    return file;
  }

  /**
   * Playlist of [fromMs, toMs): the segments that overlap it, with their wall-clock dates. [live] = the delayed view's
   * flavour: no ENDLIST (it grows), and sequence numbers that stay the same for a segment while the head slides.
   */
  async function playlist(cameraId, fromMs, toMs, segUrl, { live = false } = {}) {
    const all = await segments(cameraId);
    const first = all.findIndex((s) => s.endMs > fromMs && s.startMs < toMs);
    if (first < 0) return null;
    const segs = all.filter((s) => s.endMs > fromMs && s.startMs < toMs);
    const holesBefore = all.slice(0, first).filter((s, i) => i && s.startMs - all[i - 1].endMs > GAP_MS).length;
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', ...(live ? [] : ['#EXT-X-PLAYLIST-TYPE:VOD']), `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...segs.map((s) => (s.endMs - s.startMs) / 1000)))}`,
      `#EXT-X-MEDIA-SEQUENCE:${live ? first : 0}`, ...(live ? [`#EXT-X-DISCONTINUITY-SEQUENCE:${holesBefore}`] : [])];
    segs.forEach((s, i) => {
      if (i && s.startMs - segs[i - 1].endMs > GAP_MS) lines.push('#EXT-X-DISCONTINUITY');
      lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(s.startMs).toISOString()}`, `#EXTINF:${((s.endMs - s.startMs) / 1000).toFixed(3)},`, segUrl(s));
    });
    if (!live) lines.push('#EXT-X-ENDLIST');
    return lines.join('\n') + '\n';
  }

  /** Start of the footage kept for [cameraId] (epoch ms), or null. */
  const firstMs = async (cameraId) => (await segments(cameraId))[0]?.startMs ?? null;

  /** The archive seen as a ring buffer, so clips are cut from it by the very code that cuts them from the ring. */
  async function asRing(cameraId) {
    const segs = (await segments(cameraId)).map((s) => ({ ...s, durS: (s.endMs - s.startMs) / 1000 }));
    return { cameraId, dir: archiveDir(dataDir, cameraId), closedUntil: async () => {}, index: { covering: (a, b) => segs.filter((s) => s.endMs > a && s.startMs < b) } };
  }

  return { hide, show, asRing, offer, overview, sweep, trim, firstMs, active: () => enabled(), thumbnail, playlist, setEnabled: (fn) => { enabled = fn; } };
}

/** At boot and hourly: a Pi that was off past midnight must not keep yesterday. */
export function scheduleArchiveSweep(archive) {
  const run = () => archive.sweep().then((n) => n && log('info', 'archive_swept', { removed: n })).catch((e) => log('warn', 'archive_sweep_failed', { message: e.message }));
  run();
  setInterval(run, 3600e3).unref();
}
