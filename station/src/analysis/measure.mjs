import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pipeFrames } from './frames.mjs';

const POSE_FPS = Number(process.env.VBT_POSE_FPS ?? 10);
const PYTHON = process.env.POSE_PYTHON ?? '/opt/pose/bin/python', POSE_SCRIPT = process.env.POSE_SCRIPT ?? '/app/ml/station_pose.py';
const VBT = process.env.VBT_BIN ?? '/app/vbt/station_vbt';

const low = (cmd, args, opts) => spawn('nice', ['-n', '10', cmd, ...args], { stdio: ['pipe', 'pipe', 'pipe'], ...opts }); // the live side goes first

/**
 * Skeleton, then bar speed of one video file: the phone's own engine (vbt/), on the station. Returns
 * {overlay: {pose?, measures?}, bar: the whole analysis or null, diagnostics}. Without keypoints the bar is still searched.
 */
export async function measureClip(file, { bench = false, signal } = {}) {
  const dir = await mkdtemp(`${tmpdir()}/vbt-`), t0 = Date.now();
  try {
    let poseError, pose = '';
    try {
      pose = (await pipeFrames(file, { side: 480, fps: POSE_FPS, channels: 3, signal,
        worker: (w, h) => low(PYTHON, [POSE_SCRIPT, '--width', w, '--height', h, '--out', '-', '--model', process.env.POSE_MODEL ?? 'lightning', '--threads', '3'].map(String),
          { env: { ...process.env, MOVENET_DIR: process.env.MOVENET_DIR ?? '/app/ml/models' }, signal }) })).out;
    } catch (e) { if (signal?.aborted) throw e; poseError = e.message; }
    const poseMs = Date.now() - t0;
    await writeFile(`${dir}/pose.jsonl`, pose);
    const r = await pipeFrames(file, { side: 640, channels: 1, signal, worker: (w, h) => low(VBT, ['--width', w, '--height', h, '--pose', `${dir}/pose.jsonl`, ...(bench ? ['--bench'] : [])].map(String), { signal }) });
    const { overlay, bar, diagnostics } = JSON.parse(r.out);
    return { overlay, bar, diagnostics: { ...diagnostics, frames: r.frames, frameSize: [r.width, r.height], videoMs: Math.round(r.lastMs), poseMs, totalMs: Date.now() - t0, ...(poseError && { poseError }) } };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
