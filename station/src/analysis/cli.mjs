// Measures one video file the way the station does, to reproduce a bad reading:  node src/analysis/cli.mjs clip.mp4 [--bench]
// Prints the reps and the diagnostics; the whole result (curve, skeleton, trace) goes to clip.mp4.vbt.json.
import { writeFile } from 'node:fs/promises';
import { measureClip } from './measure.mjs';

const file = process.argv[2];
if (!file) { console.error('usage: node src/analysis/cli.mjs clip.mp4 [--bench]'); process.exit(2); }
const r = await measureClip(file, { bench: process.argv.includes('--bench') });
for (const [i, p] of (r.bar?.reps ?? []).entries()) console.log(`rep ${i + 1} @${(p.startMs / 1000).toFixed(1)}s mean ${p.mv.toFixed(2)} peak ${p.pv.toFixed(2)} m/s rom ${Math.round(p.rom * 100)} cm`);
console.log(r.overlay.measures?.summary ?? 'no measures', `${r.overlay.pose?.length ?? 0} skeleton frames`);
console.log(JSON.stringify(r.diagnostics, null, 1));
await writeFile(`${file}.vbt.json`, JSON.stringify(r));
