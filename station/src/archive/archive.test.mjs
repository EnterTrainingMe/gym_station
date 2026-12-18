import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createArchive, spansOf, parseNames, midnightOf } from './archive.mjs';

const setup = async () => {
  const d = await mkdtemp(`${tmpdir()}/arch-`);
  await mkdir(`${d}/buf/c`, { recursive: true });
  const a = createArchive({ dataDir: d });
  const seg = async (startMs, durMs) => { // a ring segment, offered to the archive
    const path = `${d}/buf/c/seg_${startMs}.ts`;
    await writeFile(path, 'x');
    await a.offer('c', path, { startMs, durS: durMs / 1000 });
  };
  return { d, a, seg };
};

test('nothing is archived unless a session is on; then segments outlive the ring file', async () => {
  const { d, a, seg } = await setup();
  await seg(1000, 2000);
  assert.deepEqual(await readdir(`${d}/archive`).catch(() => []), []);
  a.setEnabled(() => true);
  await seg(3000, 2000);
  assert.deepEqual(await readdir(`${d}/archive/c`), ['3000_2000.ts']);
});

test('spans merge touching segments and split on a hole', () => {
  const segs = parseNames(['1000_2000.ts', '3000_2000.ts', '9000_1000.ts', 'junk.txt']);
  assert.deepEqual(spansOf(segs), [{ fromMs: 1000, toMs: 5000 }, { fromMs: 9000, toMs: 10000 }]);
});

test('sweep removes what ended before this morning, keeps today', async () => {
  const { d, a, seg } = await setup();
  a.setEnabled(() => true);
  const now = new Date(2026, 11, 18, 15).getTime(), mid = midnightOf(now);
  await seg(mid - 5000, 2000);   // yesterday night
  await seg(mid + 60_000, 2000); // today
  assert.equal(await a.sweep(now), 1);
  assert.deepEqual(await readdir(`${d}/archive/c`), [`${mid + 60_000}_2000.ts`]);
});

test('playlist covers the range, marks a hole, and is a closed VOD', async () => {
  const { a, seg } = await setup();
  a.setEnabled(() => true);
  await seg(1000, 2000); await seg(3000, 2000); await seg(20_000, 2000);
  const p = await a.playlist('c', 2000, 21_000, (s) => s.name);
  assert.match(p, /ENDLIST/);
  assert.equal((p.match(/#EXTINF/g) ?? []).length, 3);
  assert.equal((p.match(/DISCONTINUITY\n/g) ?? []).length, 1);
  assert.equal(await a.playlist('c', 100_000, 200_000, (s) => s.name), null);
});

test('trim deletes the oldest footage first, across cameras, and reports what it freed', async () => {
  const { d, a, seg } = await setup();
  a.setEnabled(() => true);
  await seg(1000, 2000); await seg(5000, 2000); await seg(9000, 2000); // 1 byte each
  assert.equal(await a.trim(2), 2);
  assert.deepEqual(await readdir(`${d}/archive/c`), ['9000_2000.ts']);
  assert.equal(await a.trim(100), 1); // never more than there is
});

test('live playlist: no ENDLIST, sequence = place in the day so a sliding head keeps its numbers', async () => {
  const { a, seg } = await setup();
  a.setEnabled(() => true);
  for (const t of [1000, 3000, 5000, 7000]) await seg(t, 2000);
  const p = await a.playlist('c', 4000, Infinity, (s) => s.name, { live: true });
  assert.doesNotMatch(p, /ENDLIST/);
  assert.match(p, /MEDIA-SEQUENCE:1\n/); // 3000_2000 is the second segment of the day
  assert.equal(await a.firstMs('c'), 1000);
});

import { bucketActivity, findPeaks, activityOf } from './activity.mjs';

test('activity: quiet buckets are 0, the busiest is 100, peaks are local maxima far enough apart', () => {
  const samples = [];
  for (let s = 0; s < 40; s++) samples.push({ t: 100_000 + s * 1000, m: s >= 20 && s < 26 ? 0.1 : 0.001 }); // a set at +20..26 s
  for (let s = 0; s < 10; s++) samples.push({ t: 400_000 + s * 1000, m: 0.05 }); // a smaller one
  const levels = bucketActivity(samples, 100_000, 500_000, 20_000);
  assert.equal(levels[0], 0);
  assert.equal(Math.max(...levels), 100);
  assert.equal(levels.length, 20);
  assert.deepEqual(findPeaks(levels, 100_000, 20_000), [130_000, 410_000]);
  assert.deepEqual(findPeaks([0, 90, 100, 0], 0, 20_000), [50_000]); // neighbours within a minute: the stronger one only
});

test('activityOf reads the session event files for one camera', async () => {
  const d = await mkdtemp(`${tmpdir()}/act-`);
  await mkdir(`${d}/sessions/s-1`, { recursive: true });
  await writeFile(`${d}/sessions/s-1/events.jsonl`, [
    '{"t":1000,"type":"start"}', '{"t":2000,"cam":"a","m":0.5}', '{"t":2500,"cam":"b","m":0.9}', '{"t":3000,"cam":"a"', // half-written
  ].join('\n'));
  const r = await activityOf({ dataDir: d, cameraId: 'a', fromMs: 0, toMs: 40_000 });
  assert.equal(r.levels[0], 100);
  assert.equal(r.levels.length, 2);
});

import { spawnSync } from 'node:child_process';
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0; // the CI runner has none

test('a clip is cut from the archive with the usual cutter: the range, plus whole segments', { skip: !hasFfmpeg }, async () => {
  const { execFileSync } = await import('node:child_process');
  const { cutClip, clipPath } = await import('../clips/clips.mjs');
  const { a, d } = await setup();
  a.setEnabled(() => true);
  await mkdir(`${d}/archive/c`, { recursive: true });
  for (const start of [10_000, 12_000, 14_000]) { // three real 2 s segments
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-t', '2', '-c:v', 'libx264', '-g', '10', `${d}/archive/c/${start}_2000.ts`]);
  }
  const id = await cutClip(d, await a.asRing('c'), 12_500, 13_500, { saved: true });
  const meta = JSON.parse(await (await import('node:fs/promises')).readFile(`${d}/clips/${id}.json`, 'utf8'));
  assert.equal(meta.videoStartMs, 10_000); // 2 s pre-roll reaches back into the first segment
  assert.ok(meta.videoS >= 4);
  assert.ok((await (await import('node:fs/promises')).stat(clipPath(d, id))).size > 0);
});

test('iw link output gives the Wi-Fi name and the signal', async () => {
  const { parseIwLink } = await import('../setup/network.mjs');
  const out = 'Connected to 2c:3a:fd:38:ae:97 (on wlan0)\n\tSSID: TP-Link_5GHz_38AE97\n\tfreq: 5180\n\tsignal: -52 dBm\n';
  assert.deepEqual(parseIwLink(out), { ssid: 'TP-Link_5GHz_38AE97', signalDbm: -52 });
  assert.deepEqual(parseIwLink('Not connected.'), {});
});
