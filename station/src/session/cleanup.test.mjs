import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { sweepAutoClips, sweepSessions } from './cleanup.mjs';

const id = (n) => `00000000-0000-0000-0000-00000000000${n}`;

test('sweepAutoClips: over the cap the oldest automatic clips go, manual ones stay', async () => {
  const d = await mkdtemp(`${tmpdir()}/auto-`);
  await mkdir(`${d}/clips`);
  for (const [n, at, auto] of [[1, 100, true], [2, 200, true], [3, 300, true], [4, 50, false]]) {
    await writeFile(`${d}/clips/${id(n)}.mp4`, 'x'.repeat(10));
    await writeFile(`${d}/clips/${id(n)}.json`, JSON.stringify({ cameraId: 'c', startedAt: at, endedAt: at + 1, ...(auto && { auto: true }) }));
  }
  assert.equal(await sweepAutoClips(d, { maxBytes: 15 }), 2); // 3 x 10 B auto -> keep one
  const left = (await readdir(`${d}/clips`)).filter((n) => n.endsWith('.mp4')).sort();
  assert.deepEqual(left, [`${id(3)}.mp4`, `${id(4)}.mp4`]);
});

test('sweepSessions: expired sessions go, the running one never does, then the size cap', async () => {
  const d = await mkdtemp(`${tmpdir()}/sess-`);
  const day = 86400e3, now = Date.now();
  const make = async (name, ageMs, bytes) => {
    await mkdir(`${d}/sessions/${name}/cam`, { recursive: true });
    const f = `${d}/sessions/${name}/cam/kp.jsonl.gz`;
    await writeFile(f, 'x'.repeat(bytes));
    const t = new Date(now - ageMs);
    await utimes(f, t, t); await utimes(`${d}/sessions/${name}/cam`, t, t); await utimes(`${d}/sessions/${name}`, t, t);
  };
  await make('s-old', 20 * day, 10);
  await make('s-running', 20 * day, 10); // old files but it is the live session
  await make('s-a', 3 * day, 100);
  await make('s-b', 1 * day, 100);
  const removed = await sweepSessions(d, { ttlMs: 14 * day, maxBytes: 150, keepId: 's-running', now });
  assert.equal(removed, 2); // s-old (ttl) + s-a (size: 10 running + 100 + 100 > 150)
  assert.deepEqual((await readdir(`${d}/sessions`)).sort(), ['s-b', 's-running']);
});
