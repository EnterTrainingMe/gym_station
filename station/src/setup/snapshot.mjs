import { rtspUrlOf } from '../cameras/cameras.mjs';
import { preflight } from './probe.mjs';
import { runRtsp } from './rtspRun.mjs';

/** One JPEG frame (640 px wide) of the camera, to show what it sees before it is named/added. Doubles as a login test. */
export async function grabSnapshot(c, { timeoutMs = 10000 } = {}) {
  const bad = await preflight(c);
  if (bad) return bad;
  const r = await runRtsp('ffmpeg', ['-v', 'error', '-rtsp_transport', 'tcp', '-i', rtspUrlOf(c), '-frames:v', '1', '-vf', 'scale=640:-2', '-f', 'mjpeg', '-q:v', '5', 'pipe:1'], { timeoutMs });
  if (r.ok && r.out.length === 0) return { ok: false, code: 'UNKNOWN', message: 'the camera sent no picture' };
  return r;
}
