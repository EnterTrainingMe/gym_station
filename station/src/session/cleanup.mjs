import { readdir, stat, rm, readFile } from 'node:fs/promises';
import { deleteClip } from '../clips/clips.mjs';
import { log } from '../logging/log.mjs';

const GB = 1024 ** 3, MB = 1024 ** 2;
export const AUTO_CLIPS_MAX_BYTES = Number(process.env.AUTO_CLIPS_MAX_GB ?? 3) * GB;
export const SESSION_TTL_MS = Number(process.env.SESSION_TTL_DAYS ?? 14) * 86400e3;
export const SESSIONS_MAX_BYTES = Number(process.env.SESSIONS_MAX_MB ?? 1000) * MB;

/** Size and newest modification time of everything under [path]. */
export async function treeInfo(path) {
  let size = 0, newest = 0;
  const walk = async (p) => {
    const s = await stat(p).catch(() => null);
    if (!s) return;
    newest = Math.max(newest, s.mtimeMs);
    if (!s.isDirectory()) { size += s.size; return; }
    for (const n of await readdir(p).catch(() => [])) await walk(`${p}/${n}`);
  };
  await walk(path);
  return { size, newest };
}

/** Automatic clips are scratch footage: when they pass [maxBytes] the oldest go first. Manual clips, and an event's unsent ones, are never touched here. */
export async function sweepAutoClips(dataDir, { maxBytes = AUTO_CLIPS_MAX_BYTES } = {}) {
  const dir = `${dataDir}/clips`, autos = [];
  for (const n of await readdir(dir).catch(() => [])) {
    const m = /^([0-9a-f-]{36})\.json$/.exec(n);
    if (!m) continue;
    try {
      const meta = JSON.parse(await readFile(`${dir}/${n}`, 'utf8'));
      if (!meta.auto) continue;
      if (meta.lift && JSON.parse(await readFile(`${dir}/${m[1]}.upload.json`, 'utf8').catch(() => '{}')).state !== 'sent') continue; // an event's: the only copy until it is sent
      const size = (await stat(`${dir}/${m[1]}.mp4`)).size;
      autos.push({ id: m[1], size, at: meta.startedAt ?? 0 });
    } catch { /* half-written or gone: the ttl sweep deals with leftovers */ }
  }
  let total = autos.reduce((s, c) => s + c.size, 0), removed = 0;
  for (const c of autos.sort((a, b) => a.at - b.at)) {
    if (total <= maxBytes) break;
    await deleteClip(dataDir, c.id); total -= c.size; removed++;
  }
  return removed;
}

/** Keypoint sessions: past [ttlMs] they go, then the oldest until the folder fits [maxBytes]. [keepId] (the running session) is never removed. */
export async function sweepSessions(dataDir, { ttlMs = SESSION_TTL_MS, maxBytes = SESSIONS_MAX_BYTES, keepId = null, now = Date.now() } = {}) {
  const root = `${dataDir}/sessions`, all = [];
  for (const id of await readdir(root).catch(() => [])) {
    if (id === keepId || !/^[a-z0-9-]+$/.test(id)) continue;
    all.push({ id, ...(await treeInfo(`${root}/${id}`)) });
  }
  let removed = 0;
  const drop = async (s) => { await rm(`${root}/${s.id}`, { recursive: true, force: true }); removed++; };
  const keep = [];
  for (const s of all) (now - s.newest > ttlMs ? await drop(s) : keep.push(s));
  let total = keep.reduce((n, s) => n + s.size, (keepId ? (await treeInfo(`${root}/${keepId}`)).size : 0));
  for (const s of keep.sort((a, b) => a.newest - b.newest)) {
    if (total <= maxBytes) break;
    total -= s.size; await drop(s);
  }
  return removed;
}

/** At boot (a Pi that was off for days) and every 6 h. */
export function scheduleSessionCleanup(dataDir, activeId) {
  const run = (why) => Promise.all([sweepAutoClips(dataDir), sweepSessions(dataDir, { keepId: activeId() })])
    .then(([clips, sessions]) => log('info', 'session_swept', { why, clips, sessions }))
    .catch((e) => log('warn', 'session_sweep_failed', { message: e.message }));
  run('boot');
  setInterval(() => run('periodic'), 6 * 3600e3).unref();
}
