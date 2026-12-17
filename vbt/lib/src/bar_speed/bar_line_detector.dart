import 'dart:typed_data';
import 'dart:math' as math;

import 'package:meta/meta.dart';

import 'gray_frame.dart';

/// A long, nearly horizontal line that may be the barbell seen from the front
/// or the back (its plates are then edge-on: no circle to find). Ends in
/// 0..1 of the frame's width / height, [x1] ≤ [x2].
@immutable
class BarLineCandidate {
  const BarLineCandidate({
    required this.x1,
    required this.y1,
    required this.x2,
    required this.y2,
    required this.score,
  });

  final double x1, y1, x2, y2;

  /// Share (0..1) of the segment with a horizontal edge under it.
  final double score;

  /// Length as a fraction of the frame width, given the frame's [aspect]
  /// (width / height).
  double lengthOf(double aspect) {
    final dx = x2 - x1, dy = (y2 - y1) / aspect;
    return math.sqrt(dx * dx + dy * dy);
  }

  BarLineCandidate inset(double fraction) => BarLineCandidate(
    x1: x1 + (x2 - x1) * fraction,
    y1: y1 + (y2 - y1) * fraction,
    x2: x2 - (x2 - x1) * fraction,
    y2: y2 - (y2 - y1) * fraction,
    score: score,
  );

  factory BarLineCandidate.fromJson(Map<String, dynamic> json) =>
      BarLineCandidate(
        x1: (json['x1'] as num).toDouble(),
        y1: (json['y1'] as num).toDouble(),
        x2: (json['x2'] as num).toDouble(),
        y2: (json['y2'] as num).toDouble(),
        score: (json['score'] as num?)?.toDouble() ?? 1,
      );

  Map<String, Object?> toJson() => {
    'x1': _r4(x1),
    'y1': _r4(y1),
    'x2': _r4(x2),
    'y2': _r4(y2),
    'score': _r4(score),
  };

  @override
  bool operator ==(Object other) =>
      other is BarLineCandidate &&
      other.x1 == x1 &&
      other.y1 == y1 &&
      other.x2 == x2 &&
      other.y2 == y2;

  @override
  int get hashCode => Object.hash(x1, y1, x2, y2);
}

double _r4(double v) => (v * 10000).roundToDouble() / 10000;

/// Finds long, nearly horizontal lines (±[maxAngleDeg]): a Hough transform
/// over angle × height of the horizontal-ish edges, then each peak is walked
/// along to find its longest supported segment (gaps for hands and edge-on
/// plates allowed). The rack's crossbars, the ceiling light and the floor
/// are lines too: which one is the bar is decided by tracking them all and
/// keeping the one whose ends move together.
abstract final class BarLineDetector {
  /// A bar is only a few pixels thick: don't shrink frames much.
  static const workingWidth = 360;
  static const maxAngleDeg = 12;

  /// Shortest kept segment, fraction of the width: a bar seen from the
  /// front fills a good part of a portrait frame.
  static const minLength = 0.35;

  static List<BarLineCandidate> detect(
    GrayFrame frame, {
    int maxCandidates = 3,
  }) {
    var f = frame;
    while (f.width > workingWidth && f.width >= 2 * 64) {
      f = f.halved();
    }
    final w = f.width, h = f.height, p = f.pixels;

    // Thin horizontal ridges: a pixel darker (or lighter) than BOTH the
    // pixels k above and k below (k = 2..4). A bar is a few pixels thick;
    // step edges (rack crossbars against the wall, the floor) don't qualify
    // on both sides, so they score low.
    final ridge = Float64List(w * h);
    for (var y = 4; y < h - 4; y++) {
      for (var x = 0; x < w; x++) {
        final c = p[y * w + x];
        var best = 0;
        for (var k = 2; k <= 4; k++) {
          final a = p[(y - k) * w + x] - c, b = p[(y + k) * w + x] - c;
          if ((a > 0) == (b > 0) && a != 0 && b != 0) {
            best = math.max(best, math.min(a.abs(), b.abs()));
          }
        }
        ridge[y * w + x] = best.toDouble();
      }
    }
    final sorted = Float64List.fromList(ridge)..sort();
    final threshold = math.max(14.0, sorted[(sorted.length * 0.93).floor()]);
    final isEdge = Uint8List(w * h);
    for (var i = 0; i < w * h; i++) {
      if (ridge[i] >= threshold) isEdge[i] = 1;
    }

    // Hough: line y = c + tan(a)·(x − w/2), a in ±maxAngleDeg.
    const angles = 2 * maxAngleDeg + 1;
    final acc = Int32List(angles * h);
    final tans = [
      for (var k = 0; k < angles; k++)
        math.tan((k - maxAngleDeg) * math.pi / 180),
    ];
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        if (isEdge[y * w + x] == 0) continue;
        for (var k = 0; k < angles; k++) {
          final c = (y - tans[k] * (x - w / 2)).round();
          if (c >= 0 && c < h) acc[k * h + c]++;
        }
      }
    }
    final peaks = <(int, int, int)>[]; // angle index, c, votes
    for (var k = 0; k < angles; k++) {
      for (var c = 0; c < h; c++) {
        final v = acc[k * h + c];
        if (v < minLength * w * 0.5) continue;
        var isPeak = true;
        for (var dk = -1; dk <= 1 && isPeak; dk++) {
          for (var dc = -2; dc <= 2; dc++) {
            final kk = k + dk, cc = c + dc;
            if ((dk != 0 || dc != 0) &&
                kk >= 0 &&
                kk < angles &&
                cc >= 0 &&
                cc < h &&
                acc[kk * h + cc] > v) {
              isPeak = false;
              break;
            }
          }
        }
        if (isPeak) peaks.add((k, c, v));
      }
    }
    peaks.sort((a, b) => b.$3.compareTo(a.$3));

    final found = <BarLineCandidate>[];
    final maxGap = (0.08 * w).round();
    for (final (k, c, _) in peaks.take(40)) {
      final t = tans[k];
      bool supported(int x) {
        final y = (c + t * (x - w / 2)).round();
        for (var dy = -1; dy <= 1; dy++) {
          final yy = y + dy;
          if (yy >= 0 && yy < h && isEdge[yy * w + x] == 1) return true;
        }
        return false;
      }

      // Longest run of support with gaps ≤ maxGap.
      var bestStart = -1, bestEnd = -1, bestHits = 0;
      var start = -1, last = -1, hits = 0;
      for (var x = 0; x < w; x++) {
        if (!supported(x)) continue;
        if (start < 0 || x - last > maxGap) {
          start = x;
          hits = 0;
        }
        last = x;
        hits++;
        if (last - start > bestEnd - bestStart) {
          bestStart = start;
          bestEnd = last;
          bestHits = hits;
        }
      }
      if (bestEnd - bestStart < minLength * w) continue;
      // Ends against the line's OWN strength: background ridges (texture,
      // noise) bridge gaps and stretch the run past the bar's tips, which
      // would shrink the scale. Walk out from the middle keeping columns at
      // least 40 % as strong as the line's median.
      double strength(int x) {
        final y = (c + t * (x - w / 2)).round();
        var m = 0.0;
        for (var dy = -1; dy <= 1; dy++) {
          final yy = y + dy;
          if (yy >= 0 && yy < h) m = math.max(m, ridge[yy * w + x]);
        }
        return m;
      }

      final quarter = (bestEnd - bestStart) ~/ 4;
      final central = [
        for (var x = bestStart + quarter; x <= bestEnd - quarter; x++)
          strength(x),
      ]..sort();
      final median = central[central.length ~/ 2];
      // A bar is a clear ridge along most of its length; a line through
      // texture only collects scattered strong pixels.
      if (median < threshold) continue;
      final strong = math.max(threshold, 0.25 * median);
      bool isStrong(int x) => x >= 0 && x < w && strength(x) >= strong;
      // An end extends while ≥ 4 of 7 columns around it are strong.
      bool windowOk(int x) {
        var n = 0;
        for (var k = -3; k <= 3; k++) {
          if (isStrong(x + k)) n++;
        }
        return n >= 4;
      }

      final mid = (bestStart + bestEnd) ~/ 2;
      // Edge-on plates hide the sleeve: a stack of them is up to ~15 % of
      // the bar (seen on a real back squat), more than a hand.
      final endGap = math.max(maxGap, (0.15 * (bestEnd - bestStart)).round());
      int walk(int step) {
        var lastGood = mid;
        for (var x = mid; x >= 0 && x < w; x += step) {
          if (windowOk(x)) {
            lastGood = x;
          } else if ((x - lastGood).abs() > endGap) {
            break;
          }
        }
        // The tip: the outermost strong column next to the last good window.
        var end = lastGood;
        while (isStrong(end + step) || isStrong(end + 2 * step)) {
          end += step;
        }
        return end.clamp(0, w - 1);
      }

      bestStart = walk(-1);
      bestEnd = walk(1);
      var strongHits = 0;
      for (var x = bestStart; x <= bestEnd; x++) {
        if (strength(x) >= strong) strongHits++;
      }
      bestHits = strongHits;
      final span = bestEnd - bestStart;
      if (span < minLength * w) continue;
      final candidate = BarLineCandidate(
        x1: bestStart / w,
        y1: (c + t * (bestStart - w / 2)) / h,
        x2: bestEnd / w,
        y2: (c + t * (bestEnd - w / 2)) / h,
        score: bestHits / (span + 1),
      );
      // A bar's top and bottom edges are two lines a few pixels apart.
      final duplicate = found.any(
        (o) =>
            ((o.y1 + o.y2) / 2 - (candidate.y1 + candidate.y2) / 2).abs() * h <=
                5 &&
            o.x1 < candidate.x2 &&
            candidate.x1 < o.x2,
      );
      if (!duplicate) found.add(candidate);
    }
    final aspect = w / h;
    found.sort(
      (a, b) => (b.lengthOf(aspect) * b.score).compareTo(
        a.lengthOf(aspect) * a.score,
      ),
    );
    return found.take(maxCandidates).toList();
  }
}
