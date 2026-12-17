import 'dart:math' as math;

import 'package:meta/meta.dart';

import 'plate_tracker.dart';

/// One candidate plate followed through the video.
@immutable
class PlateTrack {
  const PlateTrack({
    required this.start,
    required this.radiusPx,
    required this.samples,
    this.stats = const {},
  });

  /// Where it was on its first frame.
  final PlateCircle start;
  final double radiusPx;
  final List<PlateSample> samples;

  /// [PlateTracker.stats] at the end.
  final Map<String, Object?> stats;

  Iterable<PlateSample> get _found => samples.where((s) => s.found);

  double get foundFraction =>
      samples.isEmpty ? 0 : _found.length / samples.length;

  /// How far it went up and down (px): 95th − 5th percentile of its height,
  /// so a single bad match doesn't count.
  double get verticalTravelPx {
    final ys = [for (final s in _found) s.y]..sort();
    if (ys.length < 5) return 0;
    return ys[(ys.length * 0.95).floor().clamp(0, ys.length - 1)] -
        ys[(ys.length * 0.05).floor()];
  }

  Map<String, Object?> summaryJson() => {
    ...start.toJson(),
    'radiusPx': _r3(radiusPx),
    'travelPx': _r3(verticalTravelPx),
    'found': _r3(foundFraction),
    ...stats,
  };
}

double _r3(double v) => (v * 1000).roundToDouble() / 1000;

/// Which tracks are the bar: one plate (side view) or both ends (front view).
@immutable
class PlateTrackChoice {
  const PlateTrackChoice(this.primary, {this.partner});
  final int primary;
  final int? partner;
  bool get frontView => partner != null;
}

/// Picks the plate on the bar among the tracked candidates: the one that goes
/// up and down (plates on a rack or the floor don't). Two moving plates of the
/// same size, far apart and moving together = the camera faces the bar.
abstract final class PlateTrackSelector {
  /// Minimum travel to count as moving, in plate radii (0.35 r ≈ 8 cm on a
  /// 45 cm plate: the shortest rep counted).
  static const minTravelRadii = 0.35;
  static const minFound = 0.5;

  static PlateTrackChoice? choose(List<PlateTrack> tracks) {
    final all = choices(tracks);
    return all.isEmpty ? null : all.first;
  }

  /// Every plausible reading of [tracks], best first: each moving plate
  /// (most travel × found first), paired with its partner when it has one.
  /// The caller tries them in order and skips any whose numbers are
  /// impossible (a track that slid onto something else).
  static List<PlateTrackChoice> choices(List<PlateTrack> tracks) {
    bool moving(PlateTrack t) =>
        t.foundFraction >= minFound &&
        t.verticalTravelPx >= minTravelRadii * t.radiusPx;
    var movers = [
      for (var i = 0; i < tracks.length; i++)
        if (moving(tracks[i])) i,
    ];
    // A plate's lip / inner ring moves with it: keep the outer circle only
    // (its radius is the plate's).
    bool inside(int i, int o) {
      final a = tracks[i], b = tracks[o];
      final dx = a.samples.first.x - b.samples.first.x;
      final dy = a.samples.first.y - b.samples.first.y;
      return b.radiusPx > a.radiusPx &&
          math.sqrt(dx * dx + dy * dy) < 0.5 * b.radiusPx;
    }

    movers = [
      for (final i in movers)
        if (!movers.any((o) => o != i && inside(i, o))) i,
    ];
    double merit(int i) => tracks[i].verticalTravelPx * tracks[i].foundFraction;
    movers.sort((a, b) => merit(b).compareTo(merit(a)));
    return [
      for (final i in movers)
        PlateTrackChoice(i, partner: _partnerOf(tracks, movers, i)),
    ];
  }

  static int? _partnerOf(
    List<PlateTrack> tracks,
    List<int> movers,
    int primary,
  ) {
    final p = tracks[primary];
    for (final i in movers) {
      if (i == primary) continue;
      final o = tracks[i];
      final ratio = o.radiusPx / p.radiusPx;
      final apart = (o.samples.first.x - p.samples.first.x).abs();
      if (ratio < 0.8 || ratio > 1.25 || apart < 3 * p.radiusPx) continue;
      if (heightCorrelation(p, o) >= 0.9) return i;
    }
    return null;
  }

  /// Pearson correlation of the two tracks' heights over the frames where
  /// both were found (0 with fewer than 10 such frames).
  static double heightCorrelation(PlateTrack a, PlateTrack b) {
    final bys = {
      for (final s in b.samples)
        if (s.found) s.tMs: s.y,
    };
    final pairs = [
      for (final s in a.samples)
        if (s.found && bys[s.tMs] != null) (s.y, bys[s.tMs]!),
    ];
    if (pairs.length < 10) return 0;
    final ma = pairs.map((p) => p.$1).reduce((x, y) => x + y) / pairs.length;
    final mb = pairs.map((p) => p.$2).reduce((x, y) => x + y) / pairs.length;
    var cov = 0.0, va = 0.0, vb = 0.0;
    for (final (x, y) in pairs) {
      cov += (x - ma) * (y - mb);
      va += (x - ma) * (x - ma);
      vb += (y - mb) * (y - mb);
    }
    return va <= 0 || vb <= 0 ? 0 : cov / math.sqrt(va * vb);
  }

  /// Front view: the bar's centre (mean of both plates) per frame where both
  /// were found, and its tilt in degrees — positive when the end on the
  /// right of the picture is lower.
  static ({List<PlateSample> centre, List<(int, double)> tilt}) mergePair(
    PlateTrack a,
    PlateTrack b,
  ) {
    final bs = {
      for (final s in b.samples)
        if (s.found) s.tMs: s,
    };
    final centre = <PlateSample>[];
    final tilt = <(int, double)>[];
    for (final s in a.samples) {
      final o = bs[s.tMs];
      if (!s.found || o == null) continue;
      final (left, right) = s.x <= o.x ? (s, o) : (o, s);
      centre.add(
        PlateSample(
          tMs: s.tMs,
          x: (s.x + o.x) / 2,
          y: (s.y + o.y) / 2,
          score: math.min(s.score, o.score),
          found: true,
        ),
      );
      tilt.add((
        s.tMs,
        math.atan2(right.y - left.y, right.x - left.x) * 180 / math.pi,
      ));
    }
    return (centre: centre, tilt: tilt);
  }
}
