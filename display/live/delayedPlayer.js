import { correction, locate, wallAt } from './delayClock.js';

const TICK_MS = 500;
const STUCK_MS = 10_000; // this long without reaching the wanted moment: start the player again
const RETRY_MS = [1000, 2000, 5000, 10_000];

/**
 * A camera [delay] seconds behind real time, from the station's ring buffer (station/src/buffer/delayed.mjs, HLS through
 * the vendored hls.js). It holds that delay on the clock: a small drift is absorbed by the speed, a big one by a jump,
 * and a new delay is only a jump. stop() must be called: a player nobody stops keeps downloading.
 */
export function delayedPlayer(cameraId, delay, token) {
  const el = document.createElement('div');
  el.className = 'delayed';
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true;
  const note = document.createElement('div');
  note.className = 'note';
  el.append(video, note);

  const src = `/delayed/${encodeURIComponent(cameraId)}.m3u8?token=${encodeURIComponent(token)}`;
  let hls = null, frags = [], fails = 0, restarts = 0, lastError = null, retry = 0, onTimeSince = Date.now(), stopped = false;

  const say = (text) => { if (note.textContent !== text) note.textContent = text; };

  function open() {
    hls?.destroy();
    frags = [];
    onTimeSince = Date.now();
    // Start near the wanted moment, then tick() places it exactly. Nothing chases the live edge.
    hls = new window.Hls({ liveSyncDuration: Math.max(delay, 1), lowLatencyMode: false, maxBufferLength: 20, maxMaxBufferLength: 40, maxBufferHole: 0.5, backBufferLength: 30 });
    const { Events, ErrorTypes } = window.Hls;
    hls.on(Events.LEVEL_UPDATED, (_, d) => { frags = d.details.fragments; });
    hls.on(Events.ERROR, (_, d) => {
      lastError = { at: Date.now(), details: d.details, fatal: d.fatal, status: d.response?.code };
      if (!d.fatal) return;
      fails++;
      if (d.type === ErrorTypes.MEDIA_ERROR && fails === 1) return hls.recoverMediaError(); // a bad frame
      again();
    });
    hls.loadSource(src);
    hls.attachMedia(video);
  }

  function again() {
    clearTimeout(retry);
    frags = []; // not judged (nor restarted) by tick() while waiting
    retry = setTimeout(() => { if (!stopped) { restarts++; open(); } }, RETRY_MS[Math.min(fails, RETRY_MS.length) - 1] ?? RETRY_MS[0]);
  }

  function tick() {
    const target = Date.now() - delay * 1000, at = locate(frags, target);
    if (at.pos === undefined) {
      onTimeSince = Date.now(); // waiting for footage is not being stuck
      if (!video.paused) video.pause();
      return say(at.gap ? 'No footage: the camera was offline' : at.ended ? 'Camera offline' : at.waitS ? `Buffering, ready in ${at.waitS} s` : 'Buffering…');
    }
    say('');
    if (video.readyState === 0) return stuck();
    if (video.paused) video.play().catch(() => {});
    const shown = wallAt(frags, video.currentTime), fix = shown === null ? { jump: true } : correction((shown - target) / 1000);
    if (fix.jump) {
      if (!video.seeking) video.currentTime = at.pos;
      return stuck();
    }
    video.playbackRate = fix.rate;
    onTimeSince = Date.now(); fails = 0;
  }

  function stuck() {
    if (Date.now() - onTimeSince < STUCK_MS) return;
    lastError = { at: Date.now(), details: 'stuck', fatal: true };
    fails++; onTimeSince = Date.now();
    again();
  }

  open();
  const timer = setInterval(tick, TICK_MS);

  return {
    el,
    setDelay(s) { if (s !== delay) { delay = s; onTimeSince = Date.now(); tick(); } },
    /** Wall-clock ms of the picture on screen, or null: what a measured set is drawn against. */
    video,
    wallMs: (t = video.currentTime) => wallAt(frags, t), // when the frame at media time t was filmed
    stats() {
      const shown = wallAt(frags, video.currentTime), q = video.getVideoPlaybackQuality?.(), b = video.buffered;
      return { cameraId, wantedDelayS: delay, delayS: shown === null ? null : Math.round((Date.now() - shown) / 100) / 10, bufferedS: b.length ? Math.round((b.end(b.length - 1) - video.currentTime) * 10) / 10 : 0,
        dropped: q?.droppedVideoFrames ?? 0, frames: q?.totalVideoFrames ?? 0, restarts, waiting: note.textContent || undefined, ...(lastError && { lastError }) };
    },
    stop() { stopped = true; clearInterval(timer); clearTimeout(retry); hls?.destroy(); video.remove(); },
  };
}
