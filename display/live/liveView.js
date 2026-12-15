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
  const hls = new window.Hls({ liveSyncDurationCount: 1, liveMaxLatencyDurationCount: 3, lowLatencyMode: false });
  hls.loadSource(src);
  hls.attachMedia(video);
  // Not buffered that far back yet (just started): try again until the footage is old enough.
  hls.on(window.Hls.Events.ERROR, (_, d) => { if (d.fatal) setTimeout(() => { hls.loadSource(src); hls.startLoad(); }, 3000); });
  return video;
}
