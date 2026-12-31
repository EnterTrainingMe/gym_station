import 'dart:math' as math;
import 'dart:typed_data';

import 'package:meta/meta.dart';

import 'gray_frame.dart';
import 'plate_tracker.dart';

/// A circle that may be a plate, with how much of its edge the frame shows.
@immutable
class PlateCandidate {
  const PlateCandidate(this.circle, this.score);

  final PlateCircle circle;

  /// Share (0..1) of points around the circle with an edge whose gradient
  /// points along the radius. A clean plate edge is ~0.8+.
  final double score;

  Map<String, Object?> toJson() => {
    ...circle.toJson(),
    'score': (score * 1000).roundToDouble() / 1000,
  };
}

/// Finds plate-sized circles on one frame, without the user: a circular
/// Hough transform on the edges proposes centres per radius, then each
/// proposal is checked by walking around it ([PlateCandidate.score]).
///
/// Racks and the floor show other plates: which one is on the bar is decided
/// later by tracking all candidates and keeping the one that moves.
abstract final class PlateDetector {
  /// Frames are reduced to at most this width first (speed).
  static const workingWidth = 240;
  static const minScore = 0.45;
  static const _checkPoints = 72;

  /// Up to [maxCandidates] circles of radius [minRadius]..[maxRadius]
  /// (fractions of the frame width), best first.
  static List<PlateCandidate> detect(
    GrayFrame frame, {
    int maxCandidates = 4,
    double minRadius = 0.04,
    double maxRadius = 0.3,
  }) {
    var f = frame;
    while (f.width > workingWidth && f.width >= 2 * 64) {
      f = f.half;
    }
    final w = f.width, h = f.height;
    final edges = _edges(f);
    if (edges.count == 0) return const [];

    // Radii on a ~6 % geometric step.
    final radii = <double>[];
    for (var r = math.max(5.0, minRadius * w); r <= maxRadius * w; r *= 1.06) {
      radii.add(r);
    }
    final acc = Uint16List(w * h);
    final proposals = <(double, double, double, int)>[]; // x, y, r, votes
    for (final r in radii) {
      acc.fillRange(0, acc.length, 0);
      for (var k = 0; k < edges.count; k++) {
        final ex = edges.x[k], ey = edges.y[k];
        final dx = edges.dx[k] * r, dy = edges.dy[k] * r;
        for (final sign in const [1, -1]) {
          final cx = (ex + sign * dx).round(), cy = (ey + sign * dy).round();
          if (cx >= 0 && cy >= 0 && cx < w && cy < h) acc[cy * w + cx]++;
        }
      }
      // Peaks of the 3×3 sums, above a quarter of the circumference.
      final need = (2 * math.pi * r * 0.25).round();
      for (var y = 1; y < h - 1; y++) {
        for (var x = 1; x < w - 1; x++) {
          final v = acc[y * w + x];
          if (v == 0) continue;
          var sum = 0, isPeak = true;
          for (var j = -1; j <= 1; j++) {
            for (var i = -1; i <= 1; i++) {
              final n = acc[(y + j) * w + x + i];
              sum += n;
              if (n > v) isPeak = false;
            }
          }
          if (!isPeak) continue;
          if (sum >= need) proposals.add((x.toDouble(), y.toDouble(), r, sum));
        }
      }
    }
    proposals.sort((a, b) => (b.$4 / b.$3).compareTo(a.$4 / a.$3));

    final out = <PlateCandidate>[];
    for (final (x, y, r, _) in proposals.take(400)) {
      final clash = out.any((c) {
        final cr = c.circle.radius * w;
        final d = math.sqrt(
          math.pow(c.circle.cx * w - x, 2) + math.pow(c.circle.cy * h - y, 2),
        );
        return d < 0.5 * math.min(cr, r) &&
            math.max(cr, r) / math.min(cr, r) < 1.4;
      });
      if (clash) continue;
      final first = _support(edges, w, h, x, y, r);
      if (first < minScore) continue;
      final (outer, score) = _outermost(edges, w, h, x, y, r, first);
      out.add(
        PlateCandidate(
          PlateCircle(
            cx: x / w,
            cy: y / h,
            radius: _refineRadius(edges, w, h, x, y, outer) / w,
          ),
          score,
        ),
      );
    }
    // A plate's hub, inner rings and arcs of its own edge are circles too,
    // and move with it: drop any circle whose centre is inside a clearly
    // bigger one (the outer one's radius is the plate's).
    out.removeWhere(
      (c) => out.any(
        (o) =>
            o.circle.radius > c.circle.radius / 0.7 &&
            math.sqrt(
                  math.pow((o.circle.cx - c.circle.cx) * w, 2) +
                      math.pow((o.circle.cy - c.circle.cy) * h, 2),
                ) <
                o.circle.radius * w,
      ),
    );
    // Near-duplicates survive refinement (two proposals growing to the same
    // edge): keep the better supported.
    out.sort((a, b) => b.score.compareTo(a.score));
    final unique = <PlateCandidate>[];
    for (final c in out) {
      final dup = unique.any((u) {
        final d = math.sqrt(
          math.pow((u.circle.cx - c.circle.cx) * w, 2) +
              math.pow((u.circle.cy - c.circle.cy) * h, 2),
        );
        final ratio = u.circle.radius / c.circle.radius;
        return d < 0.3 * math.min(u.circle.radius, c.circle.radius) * w &&
            ratio > 0.8 &&
            ratio < 1.25;
      });
      if (!dup) unique.add(c);
    }
    // The plate on the bar is usually the biggest circle around; lettering,
    // rack parts and far plates are small and often sharper (real snatch:
    // the near plate was 7th by support alone).
    unique.sort((a, b) => rank(b).compareTo(rank(a)));
    final best = unique.take(maxCandidates).toList();
    if (identical(f, frame) || best.isEmpty) return best;
    // The radius sets the m/s scale: refine it on the full-size frame.
    final full = _edges(frame);
    return [
      for (final c in best)
        PlateCandidate(
          PlateCircle(
            cx: c.circle.cx,
            cy: c.circle.cy,
            radius:
                _refineRadius(
                  full,
                  frame.width,
                  frame.height,
                  c.circle.cx * frame.width,
                  c.circle.cy * frame.height,
                  c.circle.radius * frame.width,
                ) /
                frame.width,
          ),
          c.score,
        ),
    ];
  }

  /// Share of points on the circle with an edge within 1 px (along the
  /// radius) whose gradient is radial (|cos| > 0.85) **with the same polarity**
  /// (a plate is darker or lighter than what's around it all the way round;
  /// noise isn't).
  /// Order of the candidates: support × √radius.
  static double rank(PlateCandidate c) => c.score * math.sqrt(c.circle.radius);

  static double _support(
    _Edges e,
    int w,
    int h,
    double cx,
    double cy,
    double r,
  ) {
    var outward = 0, inward = 0, inside = 0;
    for (var k = 0; k < _checkPoints; k++) {
      final a = 2 * math.pi * k / _checkPoints;
      final ux = math.cos(a), uy = math.sin(a);
      if (cx + ux * r < 1 ||
          cy + uy * r < 1 ||
          cx + ux * r >= w - 1 ||
          cy + uy * r >= h - 1) {
        continue;
      }
      inside++;
      for (final d in const [0.0, -1.0, 1.0]) {
        final px = (cx + ux * (r + d)).round(),
            py = (cy + uy * (r + d)).round();
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        final m = e.at[py * w + px];
        if (m < 0) continue;
        final cos = e.dx[m] * ux + e.dy[m] * uy;
        if (cos > 0.85) {
          outward++;
          break;
        }
        if (cos < -0.85) {
          inward++;
          break;
        }
      }
    }
    // A circle mostly outside the frame isn't trusted.
    if (inside < _checkPoints * 0.6) return 0;
    return math.max(outward, inward) / _checkPoints;
  }

  /// The plate's outer edge: rims and lips inside it are circles too and often
  /// sharper. Largest radius (up to ×1.4) still well supported.
  static (double, double) _outermost(
    _Edges e,
    int w,
    int h,
    double cx,
    double cy,
    double r,
    double score,
  ) {
    for (var f = 1.4; f > 1.0; f -= 0.02) {
      final s = _support(e, w, h, cx, cy, r * f);
      if (s >= math.max(minScore, 0.75 * score)) return (r * f, s);
    }
    return (r, score);
  }

  /// Sub-pixel edge radius: along each ray, where the gradient magnitude
  /// peaks (outermost peak) within ±8 % of [r] (parabola through the peak), median of rays.
  static double _refineRadius(
    _Edges e,
    int w,
    int h,
    double cx,
    double cy,
    double r,
  ) {
    final found = <double>[];
    for (var k = 0; k < _checkPoints; k++) {
      final a = 2 * math.pi * k / _checkPoints;
      final ux = math.cos(a), uy = math.sin(a);
      // Bilinear: a nearest-pixel profile is a staircase whose plateaus bias
      // the peak outward by up to a pixel.
      double mag(double rr) {
        final fx = cx + ux * rr, fy = cy + uy * rr;
        final x0 = fx.floor(), y0 = fy.floor();
        if (x0 < 0 || y0 < 0 || x0 + 1 >= w || y0 + 1 >= h) return 0;
        final tx = fx - x0, ty = fy - y0;
        final m = e.mag;
        return (m[y0 * w + x0] * (1 - tx) + m[y0 * w + x0 + 1] * tx) *
                (1 - ty) +
            (m[(y0 + 1) * w + x0] * (1 - tx) + m[(y0 + 1) * w + x0 + 1] * tx) *
                ty;
      }

      // The OUTERMOST edge peak: a rim or lip just inside is often sharper.
      var best = 0.0, bestR = 0.0;
      for (var rr = r * 1.08; rr >= r * 0.92; rr -= 0.25) {
        final m = mag(rr);
        if (m >= e.threshold && m > mag(rr + 0.25) && m >= mag(rr - 0.25)) {
          best = m;
          bestR = rr;
          break;
        }
      }
      if (best < e.threshold) continue;
      final a0 = mag(bestR - 1), a2 = mag(bestR + 1);
      final d = a0 - 2 * best + a2;
      found.add(
        d >= 0 ? bestR : bestR + (0.5 * (a0 - a2) / d).clamp(-0.5, 0.5),
      );
    }
    if (found.length < _checkPoints * 0.3) return r;
    found.sort();
    return found[found.length ~/ 2];
  }

  /// Sobel edges: the strongest 12 % (and at least a clear contrast).
  static _Edges _edges(GrayFrame f) {
    final w = f.width, h = f.height, p = f.pixels;
    final mag = Float64List(w * h);
    final gxs = Float64List(w * h), gys = Float64List(w * h);
    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        int at(int dx, int dy) => p[(y + dy) * w + x + dx];
        final gx =
            (at(1, -1) + 2 * at(1, 0) + at(1, 1)) -
            (at(-1, -1) + 2 * at(-1, 0) + at(-1, 1));
        final gy =
            (at(-1, 1) + 2 * at(0, 1) + at(1, 1)) -
            (at(-1, -1) + 2 * at(0, -1) + at(1, -1));
        final i = y * w + x;
        gxs[i] = gx.toDouble();
        gys[i] = gy.toDouble();
        mag[i] = math.sqrt(gx * gx + gy * gy.toDouble());
      }
    }
    // 88th percentile by counting (a full-size frame is 230,000 values), to
    // 1 gray level of gradient.
    final counts = Int32List(1500);
    for (var i = 0; i < mag.length; i++) {
      counts[mag[i].toInt()]++;
    }
    var level = 0;
    for (var left = (mag.length * 0.88).floor() - counts[0]; left >= 0;) {
      left -= counts[++level];
    }
    final threshold = math.max(120.0, level.toDouble());
    final at = Int32List(w * h)..fillRange(0, w * h, -1);
    final xs = <int>[], ys = <int>[], dxs = <double>[], dys = <double>[];
    for (var i = 0; i < w * h; i++) {
      if (mag[i] < threshold) continue;
      at[i] = xs.length;
      xs.add(i % w);
      ys.add(i ~/ w);
      dxs.add(gxs[i] / mag[i]);
      dys.add(gys[i] / mag[i]);
    }
    return _Edges(xs, ys, dxs, dys, at, mag, threshold);
  }
}

class _Edges {
  _Edges(this.x, this.y, this.dx, this.dy, this.at, this.mag, this.threshold);
  final List<int> x, y;
  final List<double> dx, dy;

  /// Edge index per pixel, -1 for none.
  final Int32List at;

  /// Gradient magnitude per pixel, and the edge threshold.
  final Float64List mag;
  final double threshold;
  int get count => x.length;
}
