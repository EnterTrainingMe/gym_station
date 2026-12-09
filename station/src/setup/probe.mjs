import { rtspUrlOf, partsOf } from '../cameras/cameras.mjs';
import { tcpOpen } from './network.mjs';
import { runRtsp } from './rtspRun.mjs';

/** Fast TCP check first, so "nothing there" is told apart from a login/path problem. null = reachable. */
export async function preflight(c) {
  const { host, port } = partsOf(c);
  return (await tcpOpen(host, port, 2000)) ? null : { ok: false, code: 'CAMERA_UNREACHABLE', message: `nothing listens on ${host}:${port}` };
}

/** Can we read video from this camera? -> {ok:true} | {ok:false, code, message}. */
export async function probeCamera(c, { timeoutMs = 8000 } = {}) {
  const bad = await preflight(c);
  if (bad) return bad;
  const r = await runRtsp('ffprobe', ['-v', 'error', '-rtsp_transport', 'tcp', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', rtspUrlOf(c)], { timeoutMs });
  return r.ok ? { ok: true } : r;
}
