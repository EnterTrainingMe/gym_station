// A recording as a <video> (muted: the camera hears the screen's speakers). range = {start, end} in seconds of the clip:
// loop only the set instead of the whole clip. The returned element is what the measures chart follows (currentTime).
export function clipElement(pane, token) {
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true;
  const range = pane.range;
  video.loop = !range;
  if (range) {
    video.onloadedmetadata = () => { video.currentTime = range.start; };
    video.ontimeupdate = () => { if (video.currentTime >= range.end) video.currentTime = range.start; };
  }
  video.src = `/clips/${encodeURIComponent(pane.clipId)}.mp4?token=${encodeURIComponent(token)}`;
  video.play().catch(() => {});
  return video;
}
