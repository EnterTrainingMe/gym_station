import { readFile } from 'node:fs/promises';

// ids end up in file paths and URLs, so they are validated here once.
export async function loadCameras(path) {
  const list = JSON.parse(await readFile(path, 'utf8'));
  const seen = new Set();
  for (const c of list) {
    if (!/^[a-z0-9_-]+$/.test(c.id ?? '') || !c.rtspUrl) throw new Error(`invalid camera: ${JSON.stringify(c.id)}`);
    if (seen.has(c.id)) throw new Error(`duplicate camera id: ${c.id}`);
    seen.add(c.id);
  }
  if (!list.length) throw new Error('cameras.json is empty');
  return list;
}

// Never expose rtspUrl (credentials) to clients.
export const publicCamera = ({ id, name }) => ({ id, name: name ?? id });
