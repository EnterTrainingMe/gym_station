import { appendFile, rename, stat, mkdir, readFile } from 'node:fs/promises';
import { redact } from '../errors/errors.mjs';

const MAX_BYTES = 2 * 1024 * 1024;
let file = null;

/** Call once at startup. Without it, logs only go to the console. */
export async function initLog(dataDir) {
  await mkdir(`${dataDir}/logs`, { recursive: true });
  file = `${dataDir}/logs/station.jsonl`;
}

/** Structured line to console + data/logs/station.jsonl (rotated at 2 MB, one old file kept). Never throws. */
export async function log(level, event, data = {}) {
  const line = redact(JSON.stringify({ at: new Date().toISOString(), level, event, ...data }));
  (level === 'error' ? console.error : console.log)(line);
  if (!file) return;
  try {
    const s = await stat(file).catch(() => null);
    if (s && s.size > MAX_BYTES) await rename(file, `${file}.1`);
    await appendFile(file, line + '\n');
  } catch { /* logging must not break the station */ }
}

export async function recentLogs(n = 50) {
  if (!file) return [];
  const text = await readFile(file, 'utf8').catch(() => '');
  return text.trim().split('\n').filter(Boolean).slice(-n).map((l) => { try { return JSON.parse(l); } catch { return { raw: l }; } });
}
