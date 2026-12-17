// Live video comes from go2rtc (WebRTC), embedded through its own player page.
// go2rtc listens on localhost only, so this works on the Pi itself. The stream has no audio (see station/src/live/go2rtc.mjs).
// With a delay (screen.delay, seconds) the same camera plays from the station's ring buffer, that many seconds behind
// (station/src/buffer/delayed.mjs, HLS through the vendored hls.js: Chromium on the Pi has no native HLS).
export function liveElement(cameraId, delay = 0, token = '') {
  if (delay > 0 && window.Hls?.isSupported()) return delayedElement(cameraId, delay, token);
  const frame = document.createElement('iframe');
  frame.allow = 'autoplay';
  frame.src = `http://${location.hostname}:1984/stream.html?src=${encodeURIComponent(cameraId)}&mode=webrtc`;
  return frame;
}

function delayedElement(cameraId, delay, token) {
  const video = document.createElement('video');
  video.muted = true; video.autoplay = true; video.playsInline = true;
  const src = `/delayed/${encodeURIComponent(cameraId)}.m3u8?delay=${delay}&token=${encodeURIComponent(token)}`;
  const hls = new window.Hls({
    // Never chase the edge: with the footage already on disk there is no reason to run with a 1-segment cushion, and
    // every stall there was a black cut. Hold a few segments, hop over small holes, keep what was played.
    liveSyncDurationCount: 3, liveMaxLatencyDurationCount: 8, lowLatencyMode: false,
    maxBufferLength: 20, maxMaxBufferLength: 40, maxBufferHole: 0.5, backBufferLength: 30,
  });
  hls.loadSource(src);
  hls.attachMedia(video);
  // Not buffered that far back yet (just started): try again until the footage is old enough.
  hls.on(window.Hls.Events.ERROR, (_, d) => {
    if (!d.fatal) return;
    if (d.type === window.Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; } // a bad frame: keep going, no reload
    setTimeout(() => { hls.loadSource(src); hls.startLoad(); }, 3000);
  });
  return video;
}
