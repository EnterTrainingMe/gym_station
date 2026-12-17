// Which moment a second recording must show next to the first one. Pure. Each = {t, start, videoStartMs?, duration}.

/** Clip time for [other] while [lead] is at lead.t: the same instant when both filmed it, else as far into its own set. */
export function alignedTime(lead, other) {
  if (filmedTogether(lead, other)) return lead.t + (lead.videoStartMs - other.videoStartMs) / 1000;
  return other.start + (lead.t - lead.start);
}

export function filmedTogether(a, b) {
  if (!a.videoStartMs || !b.videoStartMs) return false;
  const end = (c) => c.videoStartMs + c.duration * 1000;
  return a.videoStartMs < end(b) && b.videoStartMs < end(a);
}
