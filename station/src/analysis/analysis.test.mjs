import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createAnalysis } from './analysis.mjs';
import { listClips, deleteClip } from '../clips/clips.mjs';
import { parseShowinfo } from './frames.mjs';

const ID = '11111111-2222-3333-4444-555555555555';
const read = (f) => readFile(f, 'utf8').then(JSON.parse);
async function clip() {
  const dir = await mkdtemp(`${tmpdir()}/an-`);
  await mkdir(`${dir}/clips`);
  await writeFile(`${dir}/clips/${ID}.mp4`, 'x');
  await writeFile(`${dir}/clips/${ID}.json`, JSON.stringify({ cameraId: 'c', startedAt: 1, endedAt: 2 }));
  return dir;
}
const found = { overlay: { measures: { series: [{ t: 0, v: 1 }] }, pose: [] }, bar: { reps: [] }, diagnostics: { videoMs: 9 } };

test('measures a clip, stores the overlay and the state, and says so', async () => {
  const dir = await clip(), sent = [];
  const a = createAnalysis({ dataDir: dir, broadcast: (m) => sent.push(m), measure: async () => found });
  await a.enqueue(ID);
  assert.equal((await read(`${dir}/clips/${ID}.overlay.json`)).source, 'station');
  assert.deepEqual(sent.map((m) => m.state ?? m.type), ['queued', 'running', 'overlay', 'done']);
  assert.deepEqual((await listClips(dir))[0].analysis, { state: 'done' });
  await deleteClip(dir, ID);
  await assert.rejects(readFile(`${dir}/clips/${ID}.analysis.json`));
});

test("the phone's result wins, unless Measure is asked", async () => {
  const dir = await clip();
  await writeFile(`${dir}/clips/${ID}.overlay.json`, JSON.stringify({ source: 'phone', savedAt: 1, measures: { series: [] } }));
  const a = createAnalysis({ dataDir: dir, measure: async () => found });
  await a.enqueue(ID);
  assert.equal((await read(`${dir}/clips/${ID}.overlay.json`)).source, 'phone');
  assert.equal((await read(`${dir}/clips/${ID}.analysis.json`)).by, 'phone');
  await a.enqueue(ID, { force: true });
  assert.equal((await read(`${dir}/clips/${ID}.overlay.json`)).source, 'station');
});

test('failures keep a code; a job cut by a restart resumes once, then fails', async () => {
  const dir = await clip();
  const nothing = createAnalysis({ dataDir: dir, measure: async () => ({ overlay: {}, bar: null, diagnostics: {} }) });
  await nothing.enqueue(ID);
  assert.equal((await read(`${dir}/clips/${ID}.analysis.json`)).code, 'NOTHING_MEASURED');
  const missing = createAnalysis({ dataDir: dir, measure: async () => { throw Object.assign(new Error('spawn x'), { code: 'ENOENT' }); } });
  await missing.enqueue(ID);
  assert.equal((await read(`${dir}/clips/${ID}.analysis.json`)).code, 'ANALYSIS_UNAVAILABLE');

  let runs = 0;
  await writeFile(`${dir}/clips/${ID}.analysis.json`, JSON.stringify({ state: 'running', attempts: 1 }));
  const again = createAnalysis({ dataDir: dir, measure: async () => { runs++; return found; } });
  await again.resume(); await again.enqueue(ID); // the second enqueue waits for the resumed one
  assert.equal(runs, 1);
  await writeFile(`${dir}/clips/${ID}.analysis.json`, JSON.stringify({ state: 'running', attempts: 2 }));
  await createAnalysis({ dataDir: dir, measure: async () => { runs++; return found; } }).resume();
  assert.equal(runs, 1);
  assert.equal((await read(`${dir}/clips/${ID}.analysis.json`)).state, 'failed');
});

test('frame times come from ffmpeg, not from a frame rate', () => {
  assert.deepEqual(parseShowinfo('[Parsed_showinfo_2 @ 0x1] n:  12 pts:  24000 pts_time:0.8     duration:2000 fmt:gray cl:left sar:1/1 s:640x360 i:P iskey:0'), { tMs: 800, width: 640, height: 360 });
  assert.equal(parseShowinfo('frame=  10 fps=0.0'), null);
});
