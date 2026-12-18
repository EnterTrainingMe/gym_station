import { loadCameras, saveCameras, validateCamera, idFromName, partsOf } from './cameras.mjs';
import { startRingBuffer } from '../buffer/ringBuffer.mjs';
import { registerStream, removeStream } from '../live/go2rtc.mjs';
import { measureVideo, videoChanged } from './video.mjs';
import { probeCamera } from '../setup/probe.mjs';
import { isLanHost } from '../setup/network.mjs';
import { StationError } from '../errors/errors.mjs';
import { log } from '../logging/log.mjs';

const MEASURE_AT = 3; // the segment of each ffmpeg run whose frames are counted (the first ones may be partial)
const ONLINE_AGE_S = 12, WARMUP_MS = 20_000, PROBE_TTL_MS = 30_000;

/** Cameras at runtime: persisted in `file`, one ring buffer each, added/removed without a restart. */
export async function createCameraManager({ dataDir, file, onSegment = () => {} }) {
  const cameras = await loadCameras(file);
  const handles = new Map(), probes = new Map(), lastStatus = new Map();

  /** The camera's real frame rate and picture size, saved with it: another device, or another setting, is noticed by itself. */
  async function learnVideo(c, path) {
    const video = await measureVideo(path);
    if (!videoChanged(c.video, video)) return;
    log('info', 'camera_video', { cameraId: c.id, ...video, ...(c.video && { was: c.video }) });
    c.video = video;
    if (cameras.includes(c)) await saveCameras(file, cameras);
  }
  const start = async (c) => handles.set(c.id, await startRingBuffer(dataDir, c, {
    onSegment: (path, nth, seg) => { onSegment(c.id, path, seg); if (nth === MEASURE_AT) learnVideo(c, path).catch((e) => log('warn', 'camera_video_unknown', { cameraId: c.id, message: e.message })); },
  }));
  for (const c of cameras) await start(c);

  /** online | connecting | offline(+error). When our pipeline is silent we probe the real camera (cached) to say WHY. */
  async function statusOf(id) {
    const c = cameras.find((x) => x.id === id), h = handles.get(id);
    if (!c || !h) return { status: 'offline', error: { code: 'UNKNOWN_CAMERA', message: id } };
    if (h.segmentAgeS() < ONLINE_AGE_S) return { status: 'online' };
    if (Date.now() - h.startedAt < WARMUP_MS) return { status: 'connecting' };
    let p = probes.get(id);
    if (!p || Date.now() - p.at > PROBE_TTL_MS) {
      p = { at: Date.now(), result: await probeCamera(c) };
      probes.set(id, p);
    }
    const error = p.result.ok
      ? { code: 'STREAM_NOT_BUFFERING', message: 'the camera answers but the station is not recording it (go2rtc/ffmpeg)' }
      : { code: p.result.code, message: p.result.message };
    return { status: 'offline', error };
  }

  async function statuses() {
    const out = [];
    for (const c of cameras) {
      const s = await statusOf(c.id);
      const key = s.status + (s.error?.code ?? '');
      if (lastStatus.get(c.id) !== key) { // log transitions only, so a long outage is one line
        lastStatus.set(c.id, key);
        log(s.status === 'offline' ? 'error' : 'info', 'camera_status', { cameraId: c.id, status: s.status, ...s.error && { code: s.error.code, message: s.error.message } });
      }
      out.push({ id: c.id, name: c.name ?? c.id, ...s, ...(c.video && { video: c.video }) });
    }
    return out;
  }
  setInterval(() => statuses().catch(() => {}), 15_000); // makes the transitions get logged even if nobody asks

  async function add({ name, host, user, password, port, path }) {
    if (!name?.trim() || !host || !user || !password) throw new StationError('INVALID_CAMERA', 'name, host, user and password are required');
    if (!isLanHost(host)) throw new StationError('HOST_NOT_ALLOWED', `${host} is not a local address`);
    if (cameras.some((c) => partsOf(c).host === host && partsOf(c).path === (path ?? '/stream1'))) throw new StationError('DUPLICATE_CAMERA', `${host} is already added`);
    const input = { host, user, password, port: port ?? 554, path: path ?? '/stream1' };
    const probe = await probeCamera(input);
    if (!probe.ok) throw new StationError(probe.code, probe.message, 422);
    const camera = { id: idFromName(name, cameras.map((c) => c.id)), name: name.trim().slice(0, 40), ...input };
    validateCamera(camera);
    cameras.push(camera);
    await saveCameras(file, cameras);
    await registerStream(camera).catch((e) => log('warn', 'live_register_later', { cameraId: camera.id, message: e.message })); // the 10 s tick retries
    await start(camera);
    log('info', 'camera_added', { cameraId: camera.id, host });
    return camera;
  }

  async function remove(id) {
    const i = cameras.findIndex((c) => c.id === id);
    if (i < 0) throw new StationError('UNKNOWN_CAMERA', id, 404);
    cameras.splice(i, 1);
    await saveCameras(file, cameras);
    await handles.get(id)?.stop();
    handles.delete(id); probes.delete(id); lastStatus.delete(id);
    await removeStream(id);
    log('info', 'camera_removed', { cameraId: id });
  }

  return { ring: (id) => handles.get(id), list: () => cameras, statuses, statusOf, add, remove };
}
