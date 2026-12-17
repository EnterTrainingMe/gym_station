import test from 'node:test';
import assert from 'node:assert/strict';
import { frameEnergy, PerSecond } from './motion.mjs';

const W = 60, H = 30;
const frame = (fill) => { const f = Buffer.alloc(W * H * 3, fill); return f; };

test('identical frames: no motion; a moving block: some; a flash: ignored', () => {
  const a = frame(100);
  assert.equal(frameEnergy(a, frame(100), W, H), 0);
  const b = frame(100);
  for (let y = 0; y < H; y++) for (let x = 0; x < 20; x++) b[(y * W + x) * 3 + 1] = 200; // a third of the picture
  const e = frameEnergy(a, b, W, H);
  assert.ok(e > 0.25 && e < 0.45, String(e));
  assert.equal(frameEnergy(a, frame(220), W, H), 0); // everything changed: lights, not a person
});

test('small brightness drift stays under the pixel delta', () => {
  assert.equal(frameEnergy(frame(100), frame(110), W, H), 0);
});

test('PerSecond averages and releases a second once the next starts', () => {
  const p = new PerSecond();
  assert.deepEqual(p.add(10_100, 0.2), []);
  assert.deepEqual(p.add(10_600, 0.4), []);
  const [s] = p.add(11_050, 0);
  assert.equal(s.t, 10);
  assert.ok(Math.abs(s.e - 0.3) < 1e-9);
});
