import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

// area: each pixel the mean of the pixels it covers, like the phone's frame readers (a sharper scaler reads as bar jitter)
const FITS = (side) => `scale=${side}:${side}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=${process.env.VBT_SCALER ?? 'area'}`;

/** One frame's line of ffmpeg's showinfo filter -> {tMs, width, height}, or null. */
export function parseShowinfo(line) {
  const m = /showinfo.* pts_time:\s*(-?[\d.]+).* s:(\d+)x(\d+)/.exec(line);
  return m && { tMs: Number(m[1]) * 1000, width: Number(m[2]), height: Number(m[3]) };
}

/**
 * Decodes [file] and pipes every frame to the process [worker](width, height) starts: 8 bytes (float64 little-endian, ms in the
 * video: the frame's own time, not a guess from a frame rate) + the pixels. Returns what the worker printed.
 * [fps] null = every frame. [side] = the longer side, in pixels. [channels] 1 = gray, 3 = rgb.
 */
export async function pipeFrames(file, { side, fps = null, channels, signal, worker }) {
  const ffmpeg = spawn('nice', ['-n', '10', 'ffmpeg', '-hide_banner', '-nostats', '-loglevel', 'info', '-threads', '2', '-i', file, '-an', '-sn',
    '-vf', [fps && `fps=${fps}`, FITS(side), 'showinfo'].filter(Boolean).join(','), '-fps_mode', 'passthrough', '-pix_fmt', channels === 1 ? 'gray' : 'rgb24', '-f', 'rawvideo', 'pipe:1'],
  { stdio: ['ignore', 'pipe', 'pipe'], signal });
  const infos = [], lines = createInterface({ input: ffmpeg.stderr });
  let tail = '', wake = () => {};
  lines.on('line', (l) => { const i = parseShowinfo(l); if (i) infos.push(i); else tail = `${tail}${l}\n`.slice(-600); wake(); });
  const ended = new Promise((ok, fail) => { ffmpeg.on('error', fail); ffmpeg.on('close', (code) => { wake = null; ok(code); }); });
  ended.catch(() => {}); // awaited below, whatever happens first

  let child = null, out = '', err = '', done = null, frames = 0, pending = [], have = 0;
  const start = ({ width, height }) => {
    child = worker(width, height);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err = (err + d).slice(-600); });
    child.stdin.on('error', () => {}); // it died: its exit code says so
    done = new Promise((ok, fail) => { child.on('error', fail); child.on('close', ok); });
    done.catch(() => {});
  };
  for await (const chunk of ffmpeg.stdout) {
    pending.push(chunk); have += chunk.length;
    for (;;) {
      // The line about a frame and its pixels come through two pipes: wait for the line.
      while (!infos[frames] && wake) await new Promise((r) => { wake = r; setTimeout(r, 20); });
      const info = infos[frames];
      if (!info || have < info.width * info.height * channels) break;
      if (!child) start(info);
      const size = info.width * info.height * channels, all = pending.length === 1 ? pending[0] : Buffer.concat(pending);
      const head = Buffer.alloc(8); head.writeDoubleLE(info.tMs);
      pending = have > size ? [all.subarray(size)] : []; have -= size;
      child.stdin.write(head);
      if (!child.stdin.write(all.subarray(0, size)) && child.exitCode === null) await Promise.race([new Promise((r) => child.stdin.once('drain', r)), done.catch(() => {})]);
      frames++;
      if (!have) break;
    }
  }
  if (await ended !== 0) { child?.kill(); throw new Error(`ffmpeg: ${tail.slice(-300)}`); }
  if (!child) throw new Error('no picture in that video');
  child.stdin.end();
  const code = await done;
  if (code !== 0) throw new Error(`worker exited ${code}: ${err}`);
  return { out, frames, width: infos[0].width, height: infos[0].height, lastMs: infos[frames - 1].tMs };
}
