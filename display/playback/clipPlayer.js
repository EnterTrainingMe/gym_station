// A recording as a <video> (muted: the camera hears the screen's speakers). range = {start, end} in seconds of the clip:
// loop only the set instead of the whole clip. `video` is what the measures chart follows (currentTime).
// Transport (docs/protocol.md `playback`): pause, rewind, seek and frame step, from the phone (or a click: pause).
export function clipPlayer(pane, token, { deferPlay = false } = {}) {
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true;
  let range = null; // the set inside the clip, told by the overlay
  let base = 1; // the speed the phone asked for; sync nudges the real rate around it
  video.loop = true;
  const start = () => range?.start ?? 0;
  const end = () => range?.end ?? (video.duration || 0);

  // The clip's real frame duration and the time of the frame on screen, learnt from the frames as they are shown.
  let frame = 1 / 15, shown = 0, last = null;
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
  const toRange = () => { if (range && (video.currentTime < range.start - 0.05 || video.currentTime >= range.end)) video.currentTime = range.start; };
  video.onloadedmetadata = toRange;
  video.ontimeupdate = () => { if (!video.paused) toRange(); };
  const toggle = () => (video.paused ? video.play().catch(() => {}) : video.pause());
  video.onclick = toggle;
  video.src = `/clips/${encodeURIComponent(pane.clipId)}.mp4?token=${encodeURIComponent(token)}`;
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
    /** Seconds into the set (clip time minus the range start): what two recordings of one set must share. */
    offset: () => video.currentTime - start(),
    /** Keep up with the lead recording at [rel] s into its set: small gap = speed up/slow down, big gap = jump. */
    follow(rel) {
      if (video.paused || video.seeking) return;
      const diff = video.currentTime - start() - rel;
      if (Math.abs(diff) > 0.3) seek(start() + rel);
      else video.playbackRate = Math.abs(diff) < 0.02 ? base : base * (1 - Math.max(-0.25, Math.min(0.25, diff * 2)));
    },
    position: () => ({ t: Math.round(video.currentTime * 1000) / 1000, start: start(), end: end(), paused: video.paused }),
  };
}
