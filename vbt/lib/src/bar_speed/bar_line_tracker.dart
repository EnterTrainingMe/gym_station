import 'dart:math' as math;

import 'bar_line_detector.dart';
import 'gray_frame.dart';
import 'plate_tracker.dart';

/// Follows a bar seen from the front / back (a thin horizontal ridge) up and
/// down. A square template on a bar end is mostly background and sticks to
/// it (seen on a real back squat); instead, each frame, the left and right
/// thirds of the bar are moved vertically to where the ridge response summed
/// along them is strongest (sub-pixel), with constant-velocity prediction.
/// Both thirds give the bar's height at each end — so its centre and tilt.
///
/// The bar is assumed to move vertically in the picture (front / back view):
/// sideways sway isn't followed.
class BarLineTracker {
  BarLineTracker._(this.line, this._xl0, this._xl1, this._xr0, this._xr1);

  /// Starts on [first], where [line] (0..1 coordinates) was found or marked.
  factory BarLineTracker.start(GrayFrame first, BarLineCandidate line) {
    final w = first.width, h = first.height;
    final x1 = line.x1 * w, x2 = line.x2 * w, span = x2 - x1;
    if (span < 20) throw ArgumentError('Bar line too short');
    final t = BarLineTracker._(
      line,
      x1.round(),
      (x1 + span / 3).round(),
      (x2 - span / 3).round(),
      x2.round(),
    );
    t._yl = line.y1 * h + (line.y2 - line.y1) * h * (1 / 6);
    t._yr = line.y1 * h + (line.y2 - line.y1) * h * (5 / 6);
    t._refL = t._score(first, t._xl0, t._xl1, t._yl, t._slope);
    t._refR = t._score(first, t._xr0, t._xr1, t._yr, t._slope);
    t._lastT = first.tMs;
    if (t._refL <= 0 || t._refR <= 0) {
      throw ArgumentError('No ridge under the bar line');
    }
    return t;
  }

  final BarLineCandidate line;
  final int _xl0, _xl1, _xr0, _xr1;

  /// Heights (px) at the centres of the left and right thirds.
  double _yl = 0, _yr = 0;
  double _vl = 0, _vr = 0;
  double _refL = 0, _refR = 0;
  int _lastT = 0;
  int _misses = 0;
  int _frames = 0, _found = 0, _longestMiss = 0;
  static const maxMisses = 15;

  /// A third counts as found when its ridge is at least this share of the
  /// first frame's.
  static const minRelativeScore = 0.45;

  double get _slope =>
      (_yr - _yl) / (((_xr0 + _xr1) - (_xl0 + _xl1)) / 2).clamp(1, 1e9);

  bool get isLost => _misses > maxMisses;

  Map<String, Object?> get stats => {
    'frames': _frames,
    'found': _found,
    'longestMissStreak': _longestMiss,
    'refLeft': _refL.round(),
    'refRight': _refR.round(),
  };

  /// The two thirds' centres on the first frame (as end samples: where the
  /// left and right ends are followed).
  (PlateSample, PlateSample) get seedSamples => (
    PlateSample(
      tMs: _lastT,
      x: (_xl0 + _xl1) / 2,
      y: _yl,
      score: 1,
      found: true,
    ),
    PlateSample(
      tMs: _lastT,
      x: (_xr0 + _xr1) / 2,
      y: _yr,
      score: 1,
      found: true,
    ),
  );

  (PlateSample, PlateSample) track(GrayFrame frame) {
    _frames++;
    final dt = math.max(1, frame.tMs - _lastT);
    final predL = _yl + _vl * dt, predR = _yr + _vr * dt;
    final slope = _slope;
    final (yl, sl) = _search(frame, _xl0, _xl1, predL, slope);
    final (yr, sr) = _search(frame, _xr0, _xr1, predR, slope);
    final okL = sl >= minRelativeScore * _refL;
    final okR = sr >= minRelativeScore * _refR;
    final found = okL && okR;
    if (found) {
      _vl = (yl - _yl) / dt;
      _vr = (yr - _yr) / dt;
      _yl = yl;
      _yr = yr;
      _lastT = frame.tMs;
      _misses = 0;
      _found++;
    } else {
      _misses++;
      _longestMiss = math.max(_longestMiss, _misses);
    }
    PlateSample s(int x0, int x1, double y, double score) => PlateSample(
      tMs: frame.tMs,
      x: (x0 + x1) / 2,
      y: found ? y : y,
      score: score,
      found: found,
    );
    return (
      s(_xl0, _xl1, found ? yl : predL, sl / _refL),
      s(_xr0, _xr1, found ? yr : predR, sr / _refR),
    );
  }

  /// Best height for a third around [pred] (±[_searchPx] + parabola).
  (double, double) _search(
    GrayFrame f,
    int x0,
    int x1,
    double pred,
    double slope,
  ) {
    final searchPx = math.max(8, (0.04 * f.height).round());
    final c = pred.round();
    var best = -1.0, bestD = 0;
    final scores = <int, double>{};
    for (var d = -searchPx; d <= searchPx; d++) {
      final v = _score(f, x0, x1, (c + d).toDouble(), slope);
      scores[d] = v;
      if (v > best) {
        best = v;
        bestD = d;
      }
    }
    final a = scores[bestD - 1], b = scores[bestD + 1];
    var sub = 0.0;
    if (a != null && b != null) {
      final den = a - 2 * best + b;
      if (den < 0) sub = (0.5 * (a - b) / den).clamp(-0.5, 0.5);
    }
    return (c + bestD + sub, best);
  }

  /// Ridge strength summed along the third [x0..x1] whose centre is at
  /// height [yc] (sloped like the bar): per column, how much darker or
  /// lighter the row is than BOTH rows k above and below (k = 2..4).
  double _score(GrayFrame f, int x0, int x1, double yc, double slope) {
    final w = f.width, h = f.height, p = f.pixels;
    final xc = (x0 + x1) / 2;
    var sum = 0.0;
    for (var x = math.max(0, x0); x <= math.min(w - 1, x1); x++) {
      final y = (yc + slope * (x - xc)).round();
      if (y < 4 || y >= h - 4) continue;
      final cv = p[y * w + x];
      var best = 0;
      for (var k = 2; k <= 4; k++) {
        final a = p[(y - k) * w + x] - cv, b = p[(y + k) * w + x] - cv;
        if ((a > 0) == (b > 0) && a != 0 && b != 0) {
          best = math.max(best, math.min(a.abs(), b.abs()));
        }
      }
      sum += best;
    }
    return sum;
  }
}
