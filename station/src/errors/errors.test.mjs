import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRtspError, redact } from './errors.mjs';

test('redact hides rtsp credentials and tokens', () => {
  const r = redact('open rtsp://admin:s3cret@192.168.1.5:554/stream1 failed ?token=abc123&x=1');
  assert.ok(!r.includes('s3cret') && !r.includes('admin') && !r.includes('abc123'));
});

test('classifies the usual ffmpeg failures', () => {
  const c = (s) => classifyRtspError(s).code;
  assert.equal(c('method DESCRIBE failed: 401 Unauthorized'), 'CAMERA_AUTH_FAILED');
  assert.equal(c('method DESCRIBE failed: 404 Not Found'), 'CAMERA_STREAM_NOT_FOUND');
  assert.equal(c('Connection to tcp://192.168.1.5:554 failed: Connection refused'), 'CAMERA_UNREACHABLE');
  assert.equal(c('No route to host'), 'CAMERA_UNREACHABLE');
  assert.equal(c('Connection timed out'), 'CAMERA_TIMEOUT');
  assert.equal(c('something odd'), 'UNKNOWN');
});

test('classification never leaks the credentials', () => {
  const r = classifyRtspError('rtsp://admin:s3cret@10.0.0.2/stream1: 401 Unauthorized');
  assert.ok(!JSON.stringify(r).includes('s3cret'));
});
