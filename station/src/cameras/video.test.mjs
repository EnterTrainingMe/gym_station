import test from 'node:test';
import assert from 'node:assert/strict';
import { fpsOf, videoChanged } from './video.mjs';

test('the frame rate comes from the frames, whatever their order', () => {
  assert.equal(fpsOf(Array.from({ length: 31 }, (_, i) => (30 - i) / 30)), 30);
  assert.equal(fpsOf([0, 0.1]), null);
});

test('a new device or setting is a change, measuring noise is not', () => {
  const v = { fps: 15, width: 1920, height: 1080 };
  assert.ok(videoChanged(undefined, v));
  assert.ok(!videoChanged(v, { ...v, fps: 15.3 }));
  assert.ok(videoChanged(v, { ...v, fps: 60 }));
  assert.ok(videoChanged(v, { ...v, width: 3840 }));
});
