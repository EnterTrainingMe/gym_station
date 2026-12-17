// A recording as a <video> (muted: the camera hears the screen's speakers). range = {start, end} in seconds of the clip:
// loop only the set instead of the whole clip. `video` is what the measures chart follows (currentTime).
// Transport (docs/protocol.md `playback`): pause, rewind, seek and frame step, from the phone (or a click: pause).
import { alignedTime, filmedTogether } from './align.js';

export function clipPlayer(pane, token, { deferPlay = false } = {}) {
  const video = document.createElement('video');
  let failure; // why the recording does not play
  video.muted = true; video.playsInline = true;
  let range = null; // the set inside the clip, told by the overlay
  let videoStartMs = null; // when its first frame was filmed (station clock)
  let led = false; // held to another recording of the same moment: that one's loop rules, not this one's
  let base = 1; // the speed the phone asked for; sync nudges the real rate around it
  video.loop = true;
  const start = () => range?.start ?? 0;
  const end = () => range?.end ?? (video.duration || 0);

  // The clip's real frame duration (first the camera's saved rate, then learnt from the frames as they are shown) and the
  // time of the frame on screen.
  let frame = 1 / 30, shown = 0, last = null;
  const deltas = [];
  const onFrame = (_, m) => {
    const d = last && (m.mediaTime - last.mediaTime) / (m.presentedFrames - last.presentedFrames);
    if (!video.paused && d > 0.005 && d < 0.2) {
      deltas.push(d);
      if (deltas.length > 30) deltas.shift();
      frame = [...deltas].sort((a, b) => a - b)[deltas.length >> 1];
    }
    last = m; shown = m.mediaTime;
    video.requestVideoFrameCallback(onFrame);
  };
  video.requestVideoFrameCallback(onFrame);

  const seek = (t) => { video.currentTime = Math.min(Math.max(t, start()), Math.max(start(), end() - frame / 2)); };
  const toRange = () => { if (!led && range && (video.currentTime < range.start - 0.05 || video.currentTime >= range.end)) video.currentTime = range.start; };
  video.onloadedmetadata = toRange;
  video.ontimeupdate = () => { if (!video.paused) toRange(); };
  const toggle = () => (video.paused ? video.play().catch(() => {}) : video.pause());
  video.onclick = toggle;
  video.src = `/clips/${encodeURIComponent(pane.clipId)}.mp4?token=${encodeURIComponent(token)}`;
  video.addEventListener('error', () => { failure = { at: Date.now(), details: video.error?.message || `media error ${video.error?.code}`, fatal: true }; });
  if (!deferPlay) video.play().catch(() => {});
  // With several recordings on screen they start together: each waits (paused) until all can play, then all restart at once.
  const ready = new Promise((ok) => { if (video.readyState >= 3) ok(); else video.addEventListener('canplay', ok, { once: true }); });

  return {
    video,
    ready,
    /** Back to the start of the set; resolves once the picture is there (so every player can be played in the same tick). */
    seekStart() {
      return new Promise((ok) => { video.addEventListener('seeked', ok, { once: true }); video.currentTime = start(); setTimeout(ok, 1500); });
    },
    /** What the station knows of the clip: when it was filmed and by how fast a camera. */
    setSource({ videoStartMs: at, fps }) { videoStartMs = at ?? null; if (fps > 0 && !deltas.length) frame = 1 / fps; },
    setRange(r) {
      range = Number.isFinite(r?.start) && Number.isFinite(r?.end) && r.end > r.start ? r : null;
      video.loop = !range;
      if (video.readyState) toRange();
    },
    command({ action, value }) {
      if (action === 'play') video.play().catch(() => {});
      else if (action === 'pause') video.pause();
      else if (action === 'speed') video.playbackRate = base = Math.min(Math.max(value, 0.1), 2);
      else if (action === 'seek') seek(value);
      else if (action === 'skip') seek(video.currentTime + value);
      else if (action === 'step') {
        video.pause();
        seek(shown + (value + 0.5) * frame); // the middle of the wanted frame, so rounding cannot land on a neighbour
        shown = video.currentTime - frame / 2; // so two quick taps are two frames, before the new frame is shown
      }
    },
    place: () => ({ t: video.currentTime, start: start(), videoStartMs, duration: video.duration || 0 }),
    /** Keep up with the [lead] recording (its place()): small gap = speed up/slow down, big gap = jump. */
    follow(lead) {
      const me = { t: video.currentTime, start: start(), videoStartMs, duration: video.duration || 0 };
      led = filmedTogether(lead, me);
      if (video.paused || video.seeking) return;
      const want = Math.min(Math.max(alignedTime(lead, me), 0), Math.max(0, me.duration - frame)), diff = me.t - want;
      if (Math.abs(diff) > 0.3) video.currentTime = want;
      else video.playbackRate = Math.abs(diff) < 0.02 ? base : base * (1 - Math.max(-0.25, Math.min(0.25, diff * 2)));
    },
    stats() {
      const q = video.getVideoPlaybackQuality?.();
      return { clipId: pane.clipId, t: Math.round(video.currentTime * 100) / 100, fps: Math.round(1 / frame), rate: Math.round(video.playbackRate * 100) / 100, led, dropped: q?.droppedVideoFrames ?? 0, frames: q?.totalVideoFrames ?? 0, ...(failure && { lastError: failure }) };
    },
    /** Leads again (or plays alone). */
    free() { led = false; },
    position: () => ({ t: Math.round(video.currentTime * 1000) / 1000, start: start(), end: end(), paused: video.paused }),
  };
}
