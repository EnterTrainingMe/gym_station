import { readFile, writeFile, rename } from 'node:fs/promises';
import { StationError } from '../errors/errors.mjs';

const ID = /^[a-z0-9_-]{1,32}$/;

/** A camera is stored either as {rtspUrl} (hand-written) or as parts {host,user,password,port?,path?} (added by the app). */
export function rtspUrlOf(c) {
  if (c.rtspUrl) return c.rtspUrl;
  const path = (c.path ?? '/stream1').replace(/^\/?/, '/');
  return `rtsp://${encodeURIComponent(c.user)}:${encodeURIComponent(c.password)}@${c.host}:${c.port ?? 554}${path}`;
}

/** host/port/user/password/path of a camera, whichever way it is stored. */
export function partsOf(c) {
  if (!c.rtspUrl) return { host: c.host, port: c.port ?? 554, user: c.user, password: c.password, path: c.path ?? '/stream1' };
  const u = new URL(c.rtspUrl);
  return { host: u.hostname, port: Number(u.port) || 554, user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), path: u.pathname };
}

export function validateCamera(c) {
  if (!ID.test(c?.id ?? '')) throw new StationError('INVALID_CAMERA', `invalid camera id: ${JSON.stringify(c?.id)}`);
  if (!c.rtspUrl && !(c.host && c.user && c.password)) throw new StationError('INVALID_CAMERA', 'host, user and password are required');
}

// ids end up in file paths and URLs, so they are validated once, here.
export async function loadCameras(path) {
  const raw = await readFile(path, 'utf8').catch((e) => (e.code === 'ENOENT' ? '[]' : Promise.reject(e)));
  const list = JSON.parse(raw);
  const seen = new Set();
  for (const c of list) {
    validateCamera(c);
    if (seen.has(c.id)) throw new StationError('DUPLICATE_CAMERA', `duplicate camera id: ${c.id}`);
    seen.add(c.id);
  }
  return list;
}

/** Atomic write, owner-only (the file holds camera passwords). */
export async function saveCameras(path, list) {
  await writeFile(`${path}.tmp`, JSON.stringify(list, null, 2), { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

/** "Front Left!" -> "front-left", made unique against [existing]. */
export function idFromName(name, existing) {
  const base = (String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'camera').slice(0, 28);
  let id = base, n = 2;
  while (existing.includes(id)) id = `${base}-${n++}`;
  return id;
}

// Never expose credentials to clients.
export const publicCamera = ({ id, name }) => ({ id, name: name ?? id });
