import { correction, locate, wallAt } from './delayClock.js';
import { dlog } from '../log.js';

const TICK_MS = 500;
const STUCK_MS = 10_000; // this long without reaching the wanted moment: start the player again
const RETRY_MS = [1000, 2000, 5000, 10_000];

/**
 * A camera [delay] seconds behind real time, from the station's ring buffer (station/src/buffer/delayed.mjs, HLS through
 * the vendored hls.js). It holds that delay on the clock: a small drift is absorbed by the speed, a big one by a jump,
 * and a new delay is only a jump. stop() must be called: a player nobody stops keeps downloading.
 */
export function delayedPlayer(cameraId, delay, token, { onFreeze, fps } = {}) {
  const el = document.createElement('div');
  el.className = 'delayed';
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true;
  const note = document.createElement('div');
  note.className = 'note';
  el.append(video, note);

  const BACK_MARGIN_S = 60; // the playlist covers this much more than the delay: a bigger delay needs a new one
  let backS = delay + BACK_MARGIN_S;
  let at = null, appliedAt = null, fromMs = 0; // frozen on a wall-clock moment (paused, frame by frame): its footage is asked for by date
  const url = () => `/delayed/${encodeURIComponent(cameraId)}.m3u8?token=${encodeURIComponent(token)}&${at !== null ? `from=${fromMs}` : `back=${backS}`}`;
  let isLive = true; // false = a finished recording (a past session): it has an end, nothing new arrives
  let hls = null, frags = [], fails = 0, restarts = 0, lastError = null, retry = 0, onTimeSince = Date.now(), stopped = false;

  const say = (text) => { if (note.textContent !== text) note.textContent = text; };

  function open() {
    dlog('player_open', { cameraId, delay, at, fromMs, backS, url: url().replace(/token=[^&]*/, 'token=…'), restarts });
    hls?.destroy();
    frags = [];
    onTimeSince = Date.now();
    // Start near the wanted moment, then tick() places it exactly. Nothing chases the live edge.
    hls = new window.Hls({ liveSyncDuration: Math.max(delay, 1), lowLatencyMode: false, maxBufferLength: 20, maxMaxBufferLength: 40, maxBufferHole: 0.5, backBufferLength: 30 });
    const { Events, ErrorTypes } = window.Hls;
    let updates = 0;
    isLive = true;
    hls.on(Events.LEVEL_UPDATED, (_, d) => {
      frags = d.details.fragments;
      isLive = d.details.live !== false;
      if (updates++ % 15 === 0) dlog('manifest', { cameraId, updates, frags: frags.length, firstPdt: frags[0]?.programDateTime, lastPdt: frags.at(-1)?.programDateTime, firstStart: frags[0]?.start, lastEnd: frags.length ? frags.at(-1).start + frags.at(-1).duration : null, live: d.details.live });
    });
    hls.on(Events.ERROR, (_, d) => {
      lastError = { at: Date.now(), details: d.details, fatal: d.fatal, status: d.response?.code };
      dlog('hls_error', { cameraId, type: d.type, details: d.details, fatal: d.fatal, status: d.response?.code, url: String(d.url ?? d.frag?.url ?? '').slice(-70).replace(/token=[^&]*/, 'token=…') });
      if (!d.fatal) return;
      fails++;
      if (d.type === ErrorTypes.MEDIA_ERROR && fails === 1) return hls.recoverMediaError(); // a bad frame
      again();
    });
    hls.loadSource(url());
    hls.attachMedia(video);
  }

  function again() {
    clearTimeout(retry);
    frags = []; // not judged (nor restarted) by tick() while waiting
    retry = setTimeout(() => { if (!stopped) { restarts++; open(); } }, RETRY_MS[Math.min(fails, RETRY_MS.length) - 1] ?? RETRY_MS[0]);
  }

  /** Paused on [at]: seek there once (and again when the phone moves it), never chase the clock. */
  function tickFrozen() {
    const loc = locate(frags, at);
    if (loc.pos === undefined) { dlog('frozen_wait', { cameraId, at, frags: frags.length, reason: loc, firstPdt: frags[0]?.programDateTime, lastPdt: frags.at(-1)?.programDateTime }, `fw:${at}:${JSON.stringify(loc)}`); if (!video.paused) video.pause(); return say(loc.gap || loc.waitS > 20 ? 'No footage at that moment (not in the archive)' : 'Buffering…'); }
    say('');
    if (!video.paused) video.pause();
    if (appliedAt !== at && !video.seeking) { dlog('frozen_seek', { cameraId, at, pos: loc.pos, was: video.currentTime, readyState: video.readyState }); video.currentTime = loc.pos; appliedAt = at; }
    onTimeSince = Date.now(); fails = 0;
  }

  function tick() {
    if (at !== null) return tickFrozen();
    const target = Date.now() - delay * 1000, loc = locate(frags, target);
    if (loc.pos === undefined) {
      dlog('tick', { cameraId, state: 'waiting', delay, frags: frags.length, reason: loc }, `wait:${loc.gap ? 'gap' : loc.ended ? 'ended' : loc.waitS ? 'ahead' : 'empty'}`);
      onTimeSince = Date.now(); // waiting for footage is not being stuck
      if (!video.paused) video.pause();
      return say(loc.gap ? 'No footage: the camera was offline' : loc.ended ? (isLive ? 'Camera offline' : 'End of the recording') : loc.waitS ? `Buffering, ready in ${loc.waitS} s` : 'Buffering…');
    }
    say('');
    if (video.readyState === 0) return stuck();
    if (video.paused) video.play().catch(() => {});
    const shown = wallAt(frags, video.currentTime), fix = shown === null ? { jump: true } : correction((shown - target) / 1000);
    if (fix.jump) {
      dlog('tick', { cameraId, state: 'jump', delay, to: loc.pos, was: video.currentTime, shownOffByS: shown === null ? null : (shown - target) / 1000 });
      if (!video.seeking) video.currentTime = loc.pos;
      return stuck();
    }
    dlog('tick', { cameraId, state: 'playing', delay, pos: video.currentTime, rate: fix.rate }, 'playing');
    video.playbackRate = fix.rate;
    onTimeSince = Date.now(); fails = 0;
  }

  function stuck() {
    dlog('stuck_check', { cameraId, sinceMs: Date.now() - onTimeSince, readyState: video.readyState, paused: video.paused, t: video.currentTime });
    if (Date.now() - onTimeSince < STUCK_MS) return;
    lastError = { at: Date.now(), details: 'stuck', fatal: true };
    fails++; onTimeSince = Date.now();
    again();
  }

  for (const ev of ['error', 'stalled', 'waiting', 'seeking', 'seeked', 'playing', 'pause', 'ended', 'emptied']) {
    video.addEventListener(ev, () => dlog('video_' + ev, { cameraId, t: video.currentTime, readyState: video.readyState, paused: video.paused, rate: video.playbackRate, ...(ev === 'error' && { code: video.error?.code, message: video.error?.message }) }, ev === 'seeking' || ev === 'seeked' ? null : `${ev}:${Math.round(video.currentTime / 5)}`));
  }
  open();
  const timer = setInterval(tick, TICK_MS);

  return {
    el,
    setDelay(s) {
      if (s === delay) return;
      dlog('set_delay', { cameraId, from: delay, to: s, frozen: at !== null });
      delay = s; onTimeSince = Date.now();
      if (at === null && delay + 10 > backS) { backS = delay + BACK_MARGIN_S; open(); } // further back than the playlist reaches
      tick();
    },
    /** Freeze on a wall-clock moment (ms), or null to move again. */
    setAt(ms) {
      if (ms === at) return;
      dlog('set_at', { cameraId, from: at, to: ms });
      const wasFrozen = at !== null;
      at = ms;
      appliedAt = null;
      if (at === null) { backS = delay + BACK_MARGIN_S; open(); return; }
      if (!wasFrozen || at < fromMs + 1000) { fromMs = at - 30_000; open(); } // a playlist that starts a little before it, and stays
      else tickFrozen();
    },
    /** One frame forward (+1) or back (-1) from what is shown, whatever the segment edges say: media time, not wall time. */
    step(n) {
      if (at === null || video.readyState === 0) return;
      const t = video.currentTime + n / (fps?.(cameraId) || 15), w = wallAt(frags, t);
      dlog('step', { cameraId, n, fps: fps?.(cameraId), from: video.currentTime, to: t, wall: w });
      if (w === null) return;
      video.pause();
      video.currentTime = t;
      at = appliedAt = Math.round(w);
      onFreeze?.(at);
    },
    /** Wall-clock ms of the picture on screen, or null: what a measured set is drawn against. */
    video,
    wallMs: (t = video.currentTime) => wallAt(frags, t), // when the frame at media time t was filmed
    stats() {
      const shown = wallAt(frags, video.currentTime), q = video.getVideoPlaybackQuality?.(), b = video.buffered;
      return { cameraId, wantedDelayS: delay, frozenAt: at ?? undefined, delayS: shown === null ? null : Math.round((Date.now() - shown) / 100) / 10, bufferedS: b.length ? Math.round((b.end(b.length - 1) - video.currentTime) * 10) / 10 : 0,
        dropped: q?.droppedVideoFrames ?? 0, frames: q?.totalVideoFrames ?? 0, restarts, waiting: note.textContent || undefined, ...(lastError && { lastError }) };
    },
    stop() { stopped = true; clearInterval(timer); clearTimeout(retry); hls?.destroy(); video.remove(); },
  };
}
