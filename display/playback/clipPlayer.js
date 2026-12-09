const frame = document.getElementById('live');
const video = document.getElementById('clip');

export function playClip(clipId, token, { loop = true } = {}) {
  frame.hidden = true; video.hidden = false;
  video.loop = loop;
  video.src = `/clips/${encodeURIComponent(clipId)}.mp4?token=${encodeURIComponent(token)}`;
  video.play().catch(() => {});
  return video; // measures panel follows video.currentTime
}
