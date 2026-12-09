import { spawn } from 'node:child_process';
import { classifyRtspError } from '../errors/errors.mjs';
import { rtspUrlOf, partsOf } from '../cameras/cameras.mjs';
import { tcpOpen } from './network.mjs';

/**
 * Can we read video from this camera? -> {ok:true} | {ok:false, code, message}. Fast TCP check first (clear "unreachable"),
 * then ffprobe on the real URL (wrong password / wrong path / timeout are told apart by its error text).
 */
export async function probeCamera(c, { timeoutMs = 8000 } = {}) {
  const { host, port } = partsOf(c);
  if (!(await tcpOpen(host, port, 2000))) return { ok: false, code: 'CAMERA_UNREACHABLE', message: `nothing listens on ${host}:${port}` };
  return new Promise((resolve) => {
    let err = '', settled = false;
    const done = (r) => { if (!settled) { settled = true; clearTimeout(timer); resolve(r); } };
    const p = spawn('ffprobe', ['-v', 'error', '-rtsp_transport', 'tcp', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', rtspUrlOf(c)]);
    const timer = setTimeout(() => { p.kill('SIGKILL'); done({ ok: false, code: 'CAMERA_TIMEOUT', message: 'no answer in time' }); }, timeoutMs);
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => done({ ok: false, code: e.code === 'ENOENT' ? 'FFMPEG_MISSING' : 'UNKNOWN', message: e.message }));
    p.on('exit', (code) => done(code === 0 ? { ok: true } : { ok: false, ...classifyRtspError(err) }));
  });
}
