import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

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
