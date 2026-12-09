const frame = document.getElementById('live');
const video = document.getElementById('clip');

// range = {start, end} in seconds of the clip: loop only the set instead of the whole clip.
export function playClip(clipId, token, range) {
  frame.hidden = true; video.hidden = false;
  video.loop = !range;
  // `muted` is kept by liveView.js (default true)
  video.onloadedmetadata = range ? () => { video.currentTime = range.start; } : null;
  video.ontimeupdate = range ? () => { if (video.currentTime >= range.end) video.currentTime = range.start; } : null;
  video.src = `/clips/${encodeURIComponent(clipId)}.mp4?token=${encodeURIComponent(token)}`;
  video.play().catch(() => {});
  return video; // measures panel follows video.currentTime
}
