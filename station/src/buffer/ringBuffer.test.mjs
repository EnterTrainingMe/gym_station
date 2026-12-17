import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { startRingBuffer } from './ringBuffer.mjs';
import { cutClip, clipPath, overlayOf } from '../clips/clips.mjs';
import { measureVideo } from '../cameras/video.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = () => mkdtemp(`${tmpdir()}/ring-`);

/** ffmpeg whose output the test writes. */
function fake() {
  const runs = [];
  const spawnFfmpeg = () => {
    const p = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    p.kill = (sig) => { p.killed = sig; setImmediate(() => p.emit('exit', null)); };
    p.done = (n, startS, endS) => p.stdout.write(`seg_1_${n}.ts,${startS},${endS}\n`);
    runs.push(p);
    return p;
  };
  return { runs, spawnFfmpeg };
}

test('an ffmpeg that hangs without exiting is killed and started again', async (t) => {
  const f = fake();
  const ring = await startRingBuffer(await tmp(), { id: 'a' }, { ...f, stallMs: 60, tickMs: 10, restartMs: 5 });
  t.after(() => ring.stop()); // also when it fails: its timers would keep the run alive
  f.runs[0].done(1, 0, 2);
  await wait(150);
  assert.equal(f.runs[0].killed, 'SIGKILL');
  assert.ok(f.runs.length >= 2);
  f.runs.at(-1).done(1, 0, 2);
  await wait(15);
  assert.ok(ring.index.last().run >= 1);
  assert.equal(ring.index.last().seq, 1);
});

test('footage of a running recording outlives the ring, until it is released', async (t) => {
  const f = fake();
  const ring = await startRingBuffer(await tmp(), { id: 'a' }, { ...f, tickMs: 10, keepMs: 50 });
  t.after(() => ring.stop()); // also when it fails: its timers would keep the run alive
  const release = ring.hold(Date.now() - 10_000);
  f.runs[0].done(1, 0, 2);
  await wait(150);
  assert.equal(ring.index.list().length, 1);
  release();
  await wait(40);
  assert.equal(ring.index.list().length, 0);
});

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version']); return true; } catch { return false; } })();

test('real ffmpeg: exact segments, the camera rate measured, a clip that knows when it starts', { skip: !hasFfmpeg && 'needs ffmpeg' }, async (t) => {
  const dir = await tmp();
  // 15 fps, a keyframe every 3 s: segments cannot be 2 s long.
  await promisify(execFile)('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15', '-t', '30', '-c:v', 'libx264', '-g', '45', '-keyint_min', '45', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', `${dir}/cam.mp4`]);
  const t0 = Date.now(), seen = [];
  const ring = await startRingBuffer(dir, { id: 'cam' }, { source: `${dir}/cam.mp4`, onSegment: (p) => seen.push(p) });
  t.after(() => ring.stop()); // also when it fails: its timers would keep the run alive
  await wait(11_000);
  const fromMs = t0 + 5000, id = await cutClip(dir, ring, fromMs, t0 + 10_000, { fps: 15 });
  const segs = ring.index.list(); // the first one of a run is counted from 0, not from its first frame: up to a few frames long
  assert.ok(segs.length >= 3 && segs.every((s, i) => Math.abs(s.durS - 3) < (i ? 0.01 : 0.2)), JSON.stringify(segs));
  assert.ok(Math.abs(segs[0].startMs - t0) < 1000, `clock off by ${segs[0].startMs - t0} ms`);
  assert.deepEqual(await measureVideo(seen[1]), { fps: 15, width: 320, height: 180 });
  const meta = JSON.parse(await readFile(`${dir}/clips/${id}.json`, 'utf8'));
  assert.ok(meta.videoStartMs <= fromMs - 2000, 'the pre-roll is in the clip');
  assert.ok(meta.videoStartMs + meta.videoS * 1000 >= t0 + 9900, 'the end is in the clip');
  const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', clipPath(dir, id)]);
  assert.ok(Math.abs(Number(stdout) - meta.videoS) < 0.15, `${stdout} vs ${meta.videoS}`);
  const o = await overlayOf(dir, id);
  assert.ok(Math.abs(o.range.start - (fromMs - 2000 - meta.videoStartMs) / 1000) < 0.01);
});
