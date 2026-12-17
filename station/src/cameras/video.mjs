import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Frames per second from the frames' own times (what a camera declares is often wrong). Null with too few frames. */
export function fpsOf(times) {
  const t = times.filter(Number.isFinite).sort((a, b) => a - b);
  const span = t.at(-1) - t[0];
  return t.length > 5 && span > 0 ? Math.round(((t.length - 1) / span) * 10) / 10 : null;
}

/** What a piece of footage really is: {fps, width, height}. Reads the packets only, nothing is decoded. */
export async function measureVideo(file) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time:stream=width,height', '-of', 'json', file], { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 });
  const { packets = [], streams = [] } = JSON.parse(stdout);
  const fps = fpsOf(packets.map((p) => Number(p.pts_time))), { width, height } = streams[0] ?? {};
  if (!fps || !(width > 0 && height > 0)) throw new Error(`no frame rate or picture size in ${packets.length} packets`);
  return { fps, width, height };
}

/** Worth saving again? The measured rate moves by a few tenths from one piece to the next. */
export const videoChanged = (a, b) => !a || a.width !== b.width || a.height !== b.height || Math.abs(a.fps - b.fps) > 1;
