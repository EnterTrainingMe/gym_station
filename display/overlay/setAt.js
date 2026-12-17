/** The measured set filmed at [wallMs], the latest one when two overlap; null when none was. sets = [{videoStartMs, durationS}]. Pure. */
export const setAt = (sets, wallMs) => (wallMs === null ? null : sets.filter((s) => wallMs >= s.videoStartMs && wallMs < s.videoStartMs + s.durationS * 1000).sort((a, b) => b.videoStartMs - a.videoStartMs)[0] ?? null);
