import { spawn } from 'node:child_process';
import { classifyRtspError } from '../errors/errors.mjs';

/** Runs ffmpeg/ffprobe against a camera: {ok:true, out: Buffer} or {ok:false, code, message} (classified, redacted). */
export function runRtsp(cmd, args, { timeoutMs }) {
  return new Promise((resolve) => {
    let err = '', settled = false;
    const out = [];
    const done = (r) => { if (!settled) { settled = true; clearTimeout(timer); resolve(r); } };
    const p = spawn(cmd, args);
    const timer = setTimeout(() => { p.kill('SIGKILL'); done({ ok: false, code: 'CAMERA_TIMEOUT', message: 'no answer in time' }); }, timeoutMs);
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    p.on('error', (e) => done({ ok: false, code: e.code === 'ENOENT' ? 'FFMPEG_MISSING' : 'UNKNOWN', message: e.message }));
    p.on('exit', (code) => done(code === 0 ? { ok: true, out: Buffer.concat(out) } : { ok: false, ...classifyRtspError(err) }));
  });
}
