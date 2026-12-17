import { readFile, readdir, stat, writeFile, rename } from 'node:fs/promises';
import { clipPath, overlayPath, analysisPath } from '../clips/clips.mjs';
import { measureClip } from './measure.mjs';
import { redact } from '../errors/errors.mjs';
import { log } from '../logging/log.mjs';

const TIMEOUT_MS = 5 * 60_000;
const MAX_ATTEMPTS = 2; // a clip that takes the station down with it is not tried for ever
const RECENT = 10;

const readJson = (f) => readFile(f, 'utf8').then(JSON.parse).catch(() => null);
const writeJson = async (f, o) => { await writeFile(`${f}.tmp`, JSON.stringify(o)); await rename(`${f}.tmp`, f); }; // never half a file

/**
 * Measures clips one at a time. <id>.analysis.json = {state: queued|running|done|failed, code?, message?, attempts, bar?, diagnostics?}:
 * it survives a restart and holds everything needed to understand a bad reading. What is drawn goes to <id>.overlay.json.
 * A result the phone sent (a plate marked by hand) wins; only an explicit [force] replaces it.
 */
export function createAnalysis({ dataDir, broadcast = () => {}, measure = measureClip, now = Date.now, timeoutMs = TIMEOUT_MS }) {
  const waiting = new Set(), recent = [];
  let chain = Promise.resolve();

  async function save(id, state, extra = {}) {
    if (await stat(clipPath(dataDir, id)).catch(() => null)) await writeJson(analysisPath(dataDir, id), { state, at: now(), ...extra });
    broadcast({ type: 'analysis', clipId: id, state, ...(extra.code && { code: extra.code }) });
  }

  async function run(id, { force, attempts }) {
    waiting.delete(id);
    const file = clipPath(dataDir, id), startedAt = now();
    const mine = async () => { const o = await readJson(overlayPath(dataDir, id)); return !o || o.source === 'station' || (force && !(o.savedAt > startedAt)); };
    if (!(await stat(file).catch(() => null))) return; // deleted meanwhile
    if (!(await mine())) return save(id, 'done', { by: 'phone' });
    await save(id, 'running', { attempts });
    const stop = AbortSignal.timeout(timeoutMs), meta = await readJson(`${dataDir}/clips/${id}.json`);
    let result;
    try {
      const { overlay, bar, diagnostics } = await measure(file, { bench: /bench/i.test(meta?.exercise ?? ''), signal: stop });
      const found = overlay.measures || overlay.pose?.length;
      if (found && await mine()) {
        await writeJson(overlayPath(dataDir, id), { ...overlay, source: 'station', savedAt: now() });
        broadcast({ type: 'overlay', clipId: id });
      }
      result = found ? ['done', { bar, diagnostics }] : ['failed', { code: 'NOTHING_MEASURED', message: 'nobody and no bar seen', diagnostics }];
    } catch (e) {
      const code = stop.aborted ? 'ANALYSIS_TIMEOUT' : e.code === 'ENOENT' ? 'ANALYSIS_UNAVAILABLE' : 'ANALYSIS_FAILED';
      result = ['failed', { code, message: redact(e.message).slice(-400) }];
    }
    const [state, extra] = result, line = { clipId: id, state, code: extra.code, tookMs: now() - startedAt, videoMs: extra.diagnostics?.videoMs, poseMs: extra.diagnostics?.poseMs, reps: extra.bar?.reps?.length };
    recent.unshift({ at: now(), ...line }); recent.length = Math.min(recent.length, RECENT);
    log(state === 'failed' ? 'warn' : 'info', 'clip_measured', { ...line, message: extra.message });
    await save(id, state, { attempts, ...extra });
  }

  /** Queues a clip (once). Resolves when it is measured; never throws. */
  function enqueue(id, { force = false, attempts = 1 } = {}) {
    if (waiting.has(id)) return chain;
    waiting.add(id);
    const queued = save(id, 'queued', { attempts });
    // set before any await: a second call for the same clip must get this job, not the one before it
    chain = chain.then(() => queued).then(() => run(id, { force, attempts })).catch((e) => { waiting.delete(id); log('error', 'analysis_failed', { clipId: id, message: e.message }); });
    return chain;
  }

  /** At boot: what was waiting, or running when the station went down. */
  async function resume() {
    for (const n of await readdir(`${dataDir}/clips`).catch(() => [])) {
      const id = /^([0-9a-f-]{36})\.analysis\.json$/.exec(n)?.[1], a = id && await readJson(analysisPath(dataDir, id));
      if (a?.state !== 'queued' && a?.state !== 'running') continue;
      const attempts = (a.attempts ?? 1) + (a.state === 'running' ? 1 : 0);
      if (attempts > MAX_ATTEMPTS) await save(id, 'failed', { attempts, code: 'ANALYSIS_FAILED', message: 'the station stopped while measuring it' });
      else enqueue(id, { attempts });
    }
  }

  return { enqueue, resume, stats: () => ({ waiting: waiting.size, recent }) };
}
