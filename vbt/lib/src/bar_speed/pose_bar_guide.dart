import 'dart:math' as math;

import 'package:meta/meta.dart';

import '../pose/pose_analysis.dart';
import 'plate_tracker.dart';

/// How well one tracked candidate moves with the lifter's hands.
@immutable
class PoseFit {
  const PoseFit({
    required this.correlation,
    required this.gain,
    required this.distanceTorsos,
    required this.pairs,
    this.benchOk,
  });

  /// Set by [PoseBarGuide.benchFit]: the verdict of the bench rule, which
  /// replaces the hands' (their keypoints are hidden by the weight).
  final bool? benchOk;

  /// Pearson correlation of its height with the hands' (−1..1).
  final double correlation;

  /// Its vertical spread over the hands' (1 = moves as much as they do).
  final double gain;

  /// Median distance to the hands, in torso lengths.
  final double distanceTorsos;

  /// Instants compared.
  final int pairs;

  /// Part of the bar: up and down with the hands, about as much, near them.
  bool get onTheBar =>
      benchOk ??
      (pairs >= PoseBarGuide.minPairs &&
          correlation >= PoseBarGuide.minCorrelation &&
          gain >= 1 / PoseBarGuide.maxGain &&
          gain <= PoseBarGuide.maxGain &&
          distanceTorsos <= PoseBarGuide.maxDistanceTorsos);

  /// Ranking among the candidates on the bar.
  double get merit => benchOk == null
      ? correlation * math.min(gain, 1 / gain)
      : 1 / (1 + distanceTorsos);

  Map<String, Object?> toJson() => {
    'corr': _r3(correlation),
    'gain': _r3(gain),
    'dist': distanceTorsos.isFinite ? _r3(distanceTorsos) : null,
    'n': pairs,
  };
}

double _r3(double v) => (v * 1000).roundToDouble() / 1000;

/// The lifter as a guide for the bar speed: their hands hold the bar, so the
/// bar's height follows the hands' — a plate on a rack, a light or another
/// person don't. Also gives the body's own ruler (torso length) to check the
/// scale a plate gives.
///
/// Built from the keypoints of the video ([PoseFrame], 0..1 of the frame);
/// everything it returns is in pixels of a [width] × [height] frame (the
/// frames the trackers ran on).
class PoseBarGuide {
  PoseBarGuide._(this._hands, this.torsoPx, this._shoulder, this._hip);

  /// Below it a keypoint is the detector guessing.
  static const minVisibility = 0.2;
  static const minPairs = 10;
  static const minCorrelation = 0.75;

  /// Loose: a wrist keypoint also moves on its own (unracking, re-gripping),
  /// and a far plate moves less on the picture than the near hand.
  static const maxGain = 2.5;

  /// A plate is at most ~1.1 m (half a bar) from the hands sideways; a torso
  /// is ~0.5 m.
  static const maxDistanceTorsos = 2.5;

  /// Null when the keypoints never show hands and a torso.
  static PoseBarGuide? of(
    List<PoseFrame> frames, {
    required int width,
    required int height,
  }) {
    final hands = <(int, double, double)>[];
    final torsos = <double>[];
    final shoulders = <(double, double)>[], hips = <(double, double)>[];
    for (final f in frames) {
      final h = _mean(f, [
        PoseLandmarkIndex.leftWrist,
        PoseLandmarkIndex.rightWrist,
      ]);
      if (h != null) hands.add((f.tMs, h.$1 * width, h.$2 * height));
      final sh = _mean(f, [
        PoseLandmarkIndex.leftShoulder,
        PoseLandmarkIndex.rightShoulder,
      ]);
      final hp = _mean(f, [
        PoseLandmarkIndex.leftHip,
        PoseLandmarkIndex.rightHip,
      ]);
      if (sh != null) shoulders.add((sh.$1 * width, sh.$2 * height));
      if (hp != null) hips.add((hp.$1 * width, hp.$2 * height));
      for (final (s, hip) in [
        (PoseLandmarkIndex.leftShoulder, PoseLandmarkIndex.leftHip),
        (PoseLandmarkIndex.rightShoulder, PoseLandmarkIndex.rightHip),
      ]) {
        final a = f.point(s), b = f.point(hip);
        if (a.visibility < minVisibility || b.visibility < minVisibility) {
          continue;
        }
        final dx = (a.x - b.x) * width, dy = (a.y - b.y) * height;
        torsos.add(math.sqrt(dx * dx + dy * dy));
      }
    }
    // Hands may be hidden (a bench's weight): the body alone can guide.
    if ((hands.length < minPairs && shoulders.length < minPairs) ||
        torsos.isEmpty) {
      return null;
    }
    torsos.sort();
    // Upright frames show the full torso; a squat's bottom shortens it.
    return PoseBarGuide._(
      hands,
      torsos[(torsos.length * 0.75).floor()],
      _median(shoulders),
      _median(hips),
    );
  }

  static (double, double)? _median(List<(double, double)> pts) {
    if (pts.isEmpty) return null;
    final xs = [for (final p in pts) p.$1]..sort();
    final ys = [for (final p in pts) p.$2]..sort();
    return (xs[xs.length ~/ 2], ys[ys.length ~/ 2]);
  }

  /// Visibility-weighted mean of [joints] (x, y in 0..1), or null.
  static (double, double)? _mean(PoseFrame f, List<int> joints) {
    var w = 0.0, x = 0.0, y = 0.0;
    for (final j in joints) {
      final p = f.point(j);
      if (p.visibility < minVisibility) continue;
      w += p.visibility;
      x += p.x * p.visibility;
      y += p.y * p.visibility;
    }
    return w == 0 ? null : (x / w, y / w);
  }

  /// (tMs, x px, y px) of the hands, in time order.
  final List<(int, double, double)> _hands;

  /// Shoulder–hip length of the upright lifter, px.
  final double torsoPx;

  /// Where the lifter's shoulders and hips are (median px): on a bench they
  /// lie still while the bar goes up and down.
  final (double, double)? _shoulder, _hip;

  /// The hands went up and down enough for their motion to identify the
  /// bar (a set filmed, not a still lifter).
  bool get handsMove =>
      _hands.length >= minPairs && handsTravelPx >= 0.15 * torsoPx;

  /// How far the hands go up and down (95th − 5th percentile), px.
  double get handsTravelPx {
    final ys = [for (final h in _hands) h.$3]..sort();
    return ys[(ys.length * 0.95).floor().clamp(0, ys.length - 1)] -
        ys[(ys.length * 0.05).floor()];
  }

  /// A bench's bar lies over the lifter and goes up and down by about an arm
  /// (0.15–1.5 torsos), whatever their hands show: a rack's plate is further
  /// off or doesn't move. Shoulders and hips don't move on the bench.
  static const benchMaxDistanceTorsos = 2.0;
  static const benchMinTravelTorsos = 0.15, benchMaxTravelTorsos = 1.5;

  PoseFit benchFit(List<PlateSample> samples) {
    final found = [
      for (final s in samples)
        if (s.found) s,
    ];
    final body = _shoulder;
    if (found.length < minPairs || body == null) {
      return const PoseFit(
        correlation: 0,
        gain: 0,
        distanceTorsos: double.infinity,
        pairs: 0,
        benchOk: false,
      );
    }
    final xs = [for (final s in found) s.x]..sort();
    final ys = [for (final s in found) s.y]..sort();
    final mx = xs[xs.length ~/ 2], my = ys[ys.length ~/ 2];
    final travel =
        ys[(ys.length * 0.95).floor().clamp(0, ys.length - 1)] -
        ys[(ys.length * 0.05).floor()];
    // Distance to the shoulder–hip segment (to the shoulder when no hips).
    final hip = _hip ?? body;
    final dx = hip.$1 - body.$1, dy = hip.$2 - body.$2;
    final len2 = dx * dx + dy * dy;
    final t = len2 == 0
        ? 0.0
        : (((mx - body.$1) * dx + (my - body.$2) * dy) / len2).clamp(0.0, 1.0);
    final ex = body.$1 + t * dx - mx, ey = body.$2 + t * dy - my;
    final dist = math.sqrt(ex * ex + ey * ey) / torsoPx;
    return PoseFit(
      correlation: 1,
      gain: 1,
      distanceTorsos: dist,
      pairs: found.length,
      benchOk:
          dist <= benchMaxDistanceTorsos &&
          travel >= benchMinTravelTorsos * torsoPx &&
          travel <= benchMaxTravelTorsos * torsoPx,
    );
  }

  /// Compares a tracked candidate with the hands at the pose instants (the
  /// candidate's nearest found sample within half a pose step).
  PoseFit fit(List<PlateSample> samples) {
    final found = [
      for (final s in samples)
        if (s.found) s,
    ];
    final pairs = <(PlateSample, (int, double, double))>[];
    var j = 0;
    for (final h in _hands) {
      while (j + 1 < found.length &&
          (found[j + 1].tMs - h.$1).abs() <= (found[j].tMs - h.$1).abs()) {
        j++;
      }
      if (found.isEmpty || (found[j].tMs - h.$1).abs() > 60) continue;
      pairs.add((found[j], h));
    }
    if (pairs.length < minPairs) {
      return PoseFit(
        correlation: 0,
        gain: 0,
        distanceTorsos: double.infinity,
        pairs: pairs.length,
      );
    }
    final n = pairs.length;
    final ma = pairs.fold(0.0, (a, p) => a + p.$1.y) / n;
    final mb = pairs.fold(0.0, (a, p) => a + p.$2.$3) / n;
    var cov = 0.0, va = 0.0, vb = 0.0;
    final distances = <double>[];
    for (final (s, h) in pairs) {
      cov += (s.y - ma) * (h.$3 - mb);
      va += (s.y - ma) * (s.y - ma);
      vb += (h.$3 - mb) * (h.$3 - mb);
      final dx = s.x - h.$2, dy = s.y - h.$3;
      distances.add(math.sqrt(dx * dx + dy * dy));
    }
    distances.sort();
    return PoseFit(
      correlation: va <= 0 || vb <= 0 ? 0 : cov / math.sqrt(va * vb),
      gain: vb <= 0 ? 0 : math.sqrt(va / vb),
      distanceTorsos: distances[n ~/ 2] / torsoPx,
      pairs: n,
    );
  }

  /// Where the hands were at [tMs] (px), from the nearest keypoints within
  /// 150 ms; null when they weren't seen then.
  (double, double)? handsAt(int tMs) {
    var lo = 0, hi = _hands.length;
    while (lo < hi) {
      final mid = (lo + hi) >> 1;
      if (_hands[mid].$1 < tMs) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    (int, double, double)? best;
    for (final k in [lo - 1, lo]) {
      if (k < 0 || k >= _hands.length) continue;
      final h = _hands[k];
      if ((h.$1 - tMs).abs() > 150) continue;
      if (best == null || (h.$1 - tMs).abs() < (best.$1 - tMs).abs()) best = h;
    }
    return best == null ? null : (best.$2, best.$3);
  }

  Map<String, Object?> toJson() => {
    'torsoPx': _r3(torsoPx),
    'handsTravelPx': _r3(handsTravelPx),
    'handSamples': _hands.length,
  };
}
