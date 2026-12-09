import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { randomBytes, randomInt } from 'node:crypto';

/** TOKEN from the env wins; otherwise one is generated on first start and kept in data/token (no .env step). */
export async function loadToken(dataDir, envToken) {
  if (envToken) return envToken;
  const file = `${dataDir}/token`;
  const existing = (await readFile(file, 'utf8').catch(() => '')).trim();
  if (existing) return existing;
  await mkdir(dataDir, { recursive: true });
  const token = randomBytes(12).toString('hex');
  await writeFile(file, token, { mode: 0o600 });
  return token;
}

/** The 5-digit code a person types instead of the long token (CODE from the env wins; else generated once into data/code). */
export async function loadCode(dataDir, envCode) {
  if (envCode) return envCode;
  const file = `${dataDir}/code`;
  const existing = (await readFile(file, 'utf8').catch(() => '')).trim();
  if (/^\d{5}$/.test(existing)) return existing;
  await mkdir(dataDir, { recursive: true });
  const code = String(randomInt(0, 100000)).padStart(5, '0');
  await writeFile(file, code, { mode: 0o600 });
  return code;
}
