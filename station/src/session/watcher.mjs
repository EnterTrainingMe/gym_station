import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { frameEnergy, PerSecond } from './motion.mjs';
import { log } from '../logging/log.mjs';

const run = promisify(execFile);
const WIDTH = 480, FPS = 10;
const POSE_IDLE_EVERY = 5;      // while nothing moves: 2 keypoint frames per second ("nobody there / resting")
const HOT_C = 80;               // above this the Pi throttles: keep only the idle rate (checked every 30 s)
const POSE_BACKLOG_FRAMES = 6;  // a slow worker loses frames instead of memory
const WORKER_RETRIES = 5;

// A file as the source (tests, replaying a recorded session) is read at real speed.
const inputArgs = (src) => (/^rtsp:/.test(src) ? ['-rtsp_transport', 'tcp', '-timeout', '15000000', '-i', src] : ['-re', '-i', src]);
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/** The picture size ffmpeg will deliver at WIDTH px wide (the real aspect: the pose crop depends on it). */
export async function probeSize(url) {
  const { stdout } = await run('ffprobe', ['-v', 'error', ...(/^rtsp:/.test(url) ? ['-rtsp_transport', 'tcp'] : []), '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', url], { timeout: 15000 });
  const [w, h] = stdout.trim().split(',').map(Number);
  if (!(w > 0 && h > 0)) throw new Error(`no picture size from ffprobe: ${stdout.trim()}`);
  return { width: WIDTH, height: even((WIDTH * h) / w) };
}

const temperatureC = () => readFile('/sys/class/thermal/thermal_zone0/temp', 'utf8').then((t) => Number(t) / 1000, () => 0);

/**
 * One camera, one ffmpeg: decodes the stream ONCE at 10 fps / 480 px. From those frames
 *  - motion energy per second -> [onSecond]({t, e}) (t = epoch seconds)   [always; the clip cutter lives on this]
 *  - keypoints: frames piped to ml/station_pose.py, which writes the session's keypoint files   [best effort]
 * [isActive]() tells whether a set seems to be going on (keypoints at 10 fps instead of 2).
 * Restarts itself until stopped; a missing/crashing pose worker never stops the motion side.
 */
export function startWatcher({ cameraId, source, poseDir, onSecond, onKeypoints, isActive, onError, poseScript = process.env.POSE_SCRIPT ?? '/app/ml/station_pose.py', python = process.env.POSE_PYTHON ?? '/opt/pose/bin/python' }) {
  let stopped = false, ffmpeg = null, worker = null, retry = null, size = null, hot = false, workerFails = 0, workerGaveUp = process.env.POSE === '0';
  const heat = setInterval(async () => { hot = (await temperatureC()) > HOT_C; }, 30_000);

  const startWorker = () => {
    if (stopped || workerGaveUp || !size) return;
    const started = Date.now();
    const w = spawn(python, [poseScript, '--width', String(size.width), '--height', String(size.height), '--out', poseDir, '--camera', cameraId,
      '--model', process.env.POSE_MODEL ?? 'lightning', ...(onKeypoints ? ['--live'] : [])], { stdio: ['pipe', onKeypoints ? 'pipe' : 'ignore', 'pipe'], env: { ...process.env, MOVENET_DIR: process.env.MOVENET_DIR ?? '/app/ml/models' } });
    if (onKeypoints) createInterface({ input: w.stdout }).on('line', (line) => { try { onKeypoints(JSON.parse(line), size.width / size.height); } catch { /* a half line at a crash */ } });
    let err = '';
    w.stderr.on('data', (d) => { err = (err + d).slice(-800); });
    w.stdin.on('error', () => {}); // EPIPE when it dies: the exit handler below reports it
    w.on('error', (e) => { workerGaveUp = true; worker = null; onError?.('POSE_UNAVAILABLE', e.message); log('warn', 'pose_unavailable', { cameraId, message: e.message }); });
    w.on('exit', (code) => {
      if (worker === w) worker = null;
      if (stopped || workerGaveUp) return;
      workerFails = Date.now() - started > 10 * 60_000 ? 1 : workerFails + 1; // a worker that ran 10 min was fine
      log('warn', 'pose_worker_exited', { cameraId, code, stderr: err.slice(-400), fails: workerFails });
      if (workerFails > WORKER_RETRIES) { workerGaveUp = true; onError?.('POSE_FAILED', 'keypoint worker keeps crashing, session continues with video only'); return; }
      setTimeout(startWorker, 5000);
    });
    worker = w;
  };

  const startFfmpeg = () => {
    const { width, height } = size, frameBytes = width * height * 3;
    ffmpeg = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'warning', ...inputArgs(source), '-an', '-vf', `fps=${FPS},scale=${width}:${height}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '', pending = [], have = 0, a = null, b = null, n = 0;
    const perSecond = new PerSecond();
    ffmpeg.stderr.on('data', (d) => { err = (err + d).slice(-600); });
    ffmpeg.on('error', (e) => onError?.(e.code === 'ENOENT' ? 'FFMPEG_MISSING' : 'UNKNOWN', e.message));
    ffmpeg.on('exit', (c) => {
      if (stopped) return;
      log('warn', 'watcher_ffmpeg_exited', { cameraId, exit: c, stderr: err });
      retry = setTimeout(begin, 3000);
    });
    ffmpeg.stdout.on('data', (chunk) => {
      pending.push(chunk); have += chunk.length;
      while (have >= frameBytes) {
        const all = pending.length === 1 ? pending[0] : Buffer.concat(pending);
        const frame = Buffer.from(all.subarray(0, frameBytes)); // own copy: the previous two are kept for the diff
        const rest = all.subarray(frameBytes);
        pending = rest.length ? [rest] : []; have = rest.length;
        const now = Date.now();
        // 0.2 s apart: a slow bar still moves enough between the two pictures to be seen
        if (a) for (const s of perSecond.add(now, frameEnergy(a, frame, width, height))) onSecond({ t: s.t, e: s.e });
        a = b; b = frame; n++;
        if (!worker || worker.stdin.writableLength > POSE_BACKLOG_FRAMES * frameBytes) continue;
        if (!isActive() || hot) { if (n % POSE_IDLE_EVERY) continue; }
        const head = Buffer.alloc(8); head.writeDoubleLE(now);
        worker.stdin.write(head); worker.stdin.write(frame);
      }
    });
  };

  const begin = async () => {
    if (stopped) return;
    try {
      size ??= await probeSize(source);
    } catch (e) {
      retry = setTimeout(begin, 10_000); // camera off or still booting: try again, the status endpoint explains why
      return;
    }
    startFfmpeg();
    if (!worker) startWorker();
  };
  begin();

  return {
    stop() {
      stopped = true; clearInterval(heat); clearTimeout(retry);
      ffmpeg?.kill('SIGTERM');
      worker?.stdin.end(); // EOF = the worker closes its file cleanly; SIGTERM is the fallback
      const w = worker;
      if (w) setTimeout(() => w.kill('SIGTERM'), 3000).unref();
    },
  };
}
