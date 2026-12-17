import test from 'node:test';
import assert from 'node:assert/strict';
import { frameAt } from '../../../display/overlay/overlayView.js';

test('the skeleton drawn is the nearest frame, none across a gap', () => {
  const frames = [[1], [1.1], [3]];
  assert.equal(frameAt(frames, 1.06)[0], 1.1);
  assert.equal(frameAt(frames, 0.9)[0], 1);
  assert.equal(frameAt(frames, 2), null);
  assert.equal(frameAt(frames, 9), null);
});
