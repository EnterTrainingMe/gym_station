import 'dart:math' as math;

import 'dart:typed_data';
import 'package:meta/meta.dart';

import 'gray_frame.dart';
import 'plate_tracker.dart';

/// A plate found around a tracked point: an ellipse (any camera angle turns
/// the round plate into one) in pixels of the analysed frames, centre given
/// relative to the tracked point.
@immutable
class PlateEllipse {
  const PlateEllipse({
    required this.dx,
    required this.dy,
    required this.a,
    required this.b,
    required this.score,
    required this.coverage,
  });

  /// Centre minus the tracked point, px.
  final double dx, dy;

  /// Horizontal and vertical semi-axes, px.
  final double a, b;

  /// Mean radial edge strength along the rim (stabilised gradient units).
  final double score;

  /// Share of the rim where an edge was found.
  final double coverage;

  /// The plate's diameter on the picture: the major axis (a tilted circle
  /// keeps its full diameter along it, whatever the angle).
  double get diameterPx => 2 * math.max(a, b);

  Map<String, Object?> toJson() => {
    'dx': _r1(dx),
    'dy': _r1(dy),
    'a': _r1(a),
    'b': _r1(b),
    'score': _r1(score),
    'coverage': (coverage * 1000).roundToDouble() / 1000,
  };
}

double _r1(double v) => (v * 10).roundToDouble() / 10;

/// The edges that move with a tracked point, averaged over frames re-centred
/// on it: the plate (and everything bolted to the bar) stays sharp, the gym
/// behind — which the bar moves past — averages out. Then the strongest
/// plate-sized ellipse in that map.
///
/// Why: a plate tracked by its hub, a sleeve end or a far plate gives the
/// wrong scale, and an oblique camera shows the plate as an ellipse the circle
/// detector misses (real back squat, video 800). The ellipse's major axis is
/// the plate's diameter at the tracked point's depth.
abstract final class PlateEllipseScale {
  /// A 45 cm plate measured against the lifter's torso (shoulder–hip, ~0.5 m)
  /// on the picture: depth (near / far side) and build spread it, a hub, a
  /// sleeve end or a head falls below.
  static const minDiameterTorsos = 0.55, maxDiameterTorsos = 1.6;

  /// The plate around [track] with the body's size as the ruler, or null.
  static PlateEllipse? around(
    List<GrayFrame> frames,
    List<PlateSample> track, {
    required double torsoPx,
  }) {
    if (frames.isEmpty) return null;
    final f = frames.first;
    final half = math.min(1.4 * torsoPx, 0.5 * math.max(f.width, f.height));
    final edges = stabilise(frames, track, half: half.round());
    if (edges == null) return null;
    return find(
      edges,
      minR: minDiameterTorsos / 2 * torsoPx,
      maxR: maxDiameterTorsos / 2 * torsoPx,
    );
  }

  /// Width / height of the ellipses tried. The tracked thing was found as a
  /// circle (hub, collar, sleeve end — all coaxial with the plate), so the
  /// camera looks roughly along the bar and the plate is near-round too;
  /// thin ellipses were edge pairs (a rack upright, the floor) on 800, 784.
  static const _ratios = [0.75, 0.85, 0.95, 1.05, 1.15, 1.3];

  /// Frames used at most (evenly over the set).
  static const maxFrames = 120;

  /// The bar must have moved this much (in window halves) between the frames
  /// for the background to average out.
  static const minSpreadFraction = 0.15;

  /// Rim points (per ellipse) and the share of them that must sit on an edge.
  static const _rimPoints = 48;
  static const minCoverage = 0.4;

  /// Gradient field around the tracked point (window `2*half+1` square, px of
  /// the analysed frames), or null when the frames don't spread enough.
  static StabilisedEdges? stabilise(
    List<GrayFrame> frames,
    List<PlateSample> track, {
    required int half,
  }) {
    final found = [
      for (final s in track)
        if (s.found) s,
    ];
    if (found.length < 5 || frames.length < 5) return null;
    final at = <(GrayFrame, double, double)>[];
    var j = 0;
    for (final f in frames) {
      while (j + 1 < found.length &&
          (found[j + 1].tMs - f.tMs).abs() <= (found[j].tMs - f.tMs).abs()) {
        j++;
      }
      if ((found[j].tMs - f.tMs).abs() > 40) continue;
      at.add((f, found[j].x, found[j].y));
    }
    if (at.length < 5) return null;
    final ys = [for (final p in at) p.$3]..sort();
    if (ys.last - ys.first < minSpreadFraction * half) return null;
    // Evenly over the set (tried: spread over bar heights — fewer frames,
    // noisier map, worse on 800 and 795).
    final step = (at.length / maxFrames).ceil();
    final picked = [for (var k = 0; k < at.length; k += step) at[k]];
    final size = 2 * half + 1;
    final gx = Float64List(size * size), gy = Float64List(size * size);
    final mag = Float64List(size * size), n = Int32List(size * size);
    for (final (f, x0, y0) in picked) {
      final cx = x0.round(), cy = y0.round();
      final w = f.width, p = f.pixels;
      for (var v = -half; v <= half; v++) {
        final y = cy + v;
        if (y < 1 || y >= f.height - 1) continue;
        for (var u = -half; u <= half; u++) {
          final x = cx + u;
          if (x < 1 || x >= w - 1) continue;
          final i = y * w + x;
          final dx = (p[i + 1] - p[i - 1]) / 2.0;
          final dy = (p[i + w] - p[i - w]) / 2.0;
          final k = (v + half) * size + (u + half);
          gx[k] += dx;
          gy[k] += dy;
          mag[k] += math.sqrt(dx * dx + dy * dy);
          n[k]++;
        }
      }
    }
    // Seen on too few frames (the window left the picture): no evidence.
    final minSeen = (0.6 * picked.length).ceil();
    for (var k = 0; k < size * size; k++) {
      if (n[k] < minSeen) {
        gx[k] = gy[k] = mag[k] = 0;
        continue;
      }
      gx[k] /= n[k];
      gy[k] /= n[k];
      mag[k] /= n[k];
    }
    return StabilisedEdges(half, gx, gy, mag, picked.length);
  }

  /// The plate around the tracked point: the biggest ellipse whose rim is
  /// well supported (≥ ¾ of the best score), semi-axes [minR]..[maxR] px,
  /// aspect (a/b) 0.75..1.3, centre within the window's inner part.
  static PlateEllipse? find(
    StabilisedEdges edges, {
    required double minR,
    required double maxR,
  }) {
    // Coarse: every 2nd px of centre, radius steps of 6 %, [_ratios].
    final threshold = edges.edgeThreshold;
    final cands = <PlateEllipse>[];
    final h = edges.half;
    // The tracked point is on the bar's axis: the plate's centre is beside
    // it along the bar (oblique view), barely above or below.
    final reachX = (0.6 * h).round(), reachY = (0.3 * h).round();
    for (var cy = -reachY; cy <= reachY; cy += 2) {
      for (var cx = -reachX; cx <= reachX; cx += 2) {
        for (var b = minR; b <= maxR; b *= 1.06) {
          for (final ratio in _ratios) {
            final a = b * ratio;
            if (cx.abs() + a > h || cy.abs() + b > h) continue;
            final e = _score(
              edges,
              cx.toDouble(),
              cy.toDouble(),
              a,
              b,
              threshold,
            );
            if (e != null) cands.add(e);
          }
        }
      }
    }
    if (cands.isEmpty) return null;
    cands.sort((x, y) => y.score.compareTo(x.score));
    final best = cands.first.score;
    // The outer rim, not the hub or a lip inside: biggest well-supported one.
    final good = [
      for (final c in cands)
        if (c.score >= 0.75 * best) c,
    ]..sort((x, y) => y.diameterPx.compareTo(x.diameterPx));
    final pick = good.first;
    // Fine: ±1 px centre, ±3 % axes.
    var refined = pick;
    for (var cy = pick.dy - 1; cy <= pick.dy + 1; cy += 0.5) {
      for (var cx = pick.dx - 1; cx <= pick.dx + 1; cx += 0.5) {
        for (var sa = 0.97; sa <= 1.031; sa += 0.01) {
          for (var sb = 0.97; sb <= 1.031; sb += 0.01) {
            final e = _score(
              edges,
              cx,
              cy,
              pick.a * sa,
              pick.b * sb,
              threshold,
            );
            if (e != null && e.score > refined.score) refined = e;
          }
        }
      }
    }
    return refined;
  }

  static final _rim = [
    for (var i = 0; i < _rimPoints; i++)
      (
        math.cos(2 * math.pi * i / _rimPoints),
        math.sin(2 * math.pi * i / _rimPoints),
      ),
  ];

  static PlateEllipse? _score(
    StabilisedEdges e,
    double cx,
    double cy,
    double a,
    double b,
    double threshold,
  ) {
    var sum = 0.0;
    var hits = 0;
    for (var i = 0; i < _rimPoints; i++) {
      // Too few edges left to reach [minCoverage]: most places.
      if (hits + _rimPoints - i < minCoverage * _rimPoints) return null;
      final (c, s) = _rim[i];
      final x = cx + a * c, y = cy + b * s;
      // Outward normal of the ellipse at that point.
      var nx = c / a, ny = s / b;
      final nl = math.sqrt(nx * nx + ny * ny);
      nx /= nl;
      ny /= nl;
      final (gx, gy) = e.at(x, y);
      final radial = (gx * nx + gy * ny).abs();
      if (radial >= threshold) hits++;
      // Capped: one very strong edge (the bar itself) must not carry a rim.
      sum += math.min(radial, 1.5 * threshold);
    }
    final coverage = hits / _rimPoints;
    if (coverage < minCoverage) return null;
    return PlateEllipse(
      dx: cx,
      dy: cy,
      a: a,
      b: b,
      score: sum / _rimPoints * coverage,
      coverage: coverage,
    );
  }
}

/// Mean gradient around a tracked point over many frames (see
/// [PlateEllipseScale.stabilise]); index (u, v) relative to the point.
class StabilisedEdges {
  StabilisedEdges(this.half, this.gx, this.gy, this.magnitude, this.frames);

  final int half;
  final Float64List gx, gy, magnitude;
  final int frames;

  int get size => 2 * half + 1;

  /// Bilinear mean gradient at (u, v) px from the tracked point.
  (double, double) at(double u, double v) {
    final x = u + half, y = v + half;
    final x0 = x.floor(), y0 = y.floor();
    if (x0 < 0 || y0 < 0 || x0 >= size - 1 || y0 >= size - 1) return (0, 0);
    final fx = x - x0, fy = y - y0;
    double lerp(Float64List m) {
      final i = y0 * size + x0;
      return (m[i] * (1 - fx) + m[i + 1] * fx) * (1 - fy) +
          (m[i + size] * (1 - fx) + m[i + size + 1] * fx) * fy;
    }

    return (lerp(gx), lerp(gy));
  }

  /// What counts as an edge: the 85th percentile of the stabilised gradient
  /// (things that move with the bar are a minority of the window).
  late final double edgeThreshold = () {
    final m = [
      for (var k = 0; k < gx.length; k++)
        math.sqrt(gx[k] * gx[k] + gy[k] * gy[k]),
    ]..sort();
    return math.max(2.0, m[(m.length * 0.85).floor()]);
  }();

  /// The stabilised edge strength as an 8-bit image (debug / notes).
  Uint8List toGray() {
    final out = Uint8List(gx.length);
    final t = edgeThreshold * 4;
    for (var k = 0; k < gx.length; k++) {
      final m = math.sqrt(gx[k] * gx[k] + gy[k] * gy[k]);
      out[k] = (255 * math.min(1.0, m / t)).round();
    }
    return out;
  }
}
