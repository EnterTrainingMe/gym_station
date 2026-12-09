// Segment files are named seg_<startEpochSeconds>.ts and last SEG seconds each.
export const SEG = 2;

export const segStart = (name) => Number(/^seg_(\d+)\.ts$/.exec(name)?.[1]);

/** Segments covering [fromS, toS] (epoch s) and the offset of fromS inside the first one. */
export function pickSegments(names, fromS, toS) {
  const sorted = names.filter((n) => !Number.isNaN(segStart(n))).sort();
  const picked = sorted.filter((n) => segStart(n) + SEG > fromS && segStart(n) < toS);
  if (!picked.length) return null;
  return { files: picked, offset: Math.max(0, fromS - segStart(picked[0])), duration: toS - fromS };
}
