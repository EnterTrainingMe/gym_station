import 'dart:typed_data';
import 'dart:math' as math;

import 'package:meta/meta.dart';

import 'gray_frame.dart';

/// Where the plate (the bar's end) is on one frame, as the user marked it:
/// centre in 0..1 of the frame's width / height, [radius] as a fraction of the
/// frame's **width** (so it survives a resize of the frame).
@immutable
class PlateCircle {
  const PlateCircle({required this.cx, required this.cy, required this.radius});

  final double cx;
  final double cy;
  final double radius;

  factory PlateCircle.fromJson(Map<String, dynamic> json) => PlateCircle(
    cx: (json['cx'] as num).toDouble(),
    cy: (json['cy'] as num).toDouble(),
    radius: (json['r'] as num).toDouble(),
  );

  Map<String, dynamic> toJson() => {'cx': cx, 'cy': cy, 'r': radius};

  @override
  bool operator ==(Object other) =>
      other is PlateCircle &&
      other.cx == cx &&
      other.cy == cy &&
      other.radius == radius;

  @override
  int get hashCode => Object.hash(cx, cy, radius);
}

/// The plate centre on one frame, in pixels of the tracked frames.
@immutable
class PlateSample {
  const PlateSample({
    required this.tMs,
    required this.x,
    required this.y,
    required this.score,
    required this.found,
  });

  final int tMs;
  final double x;
  final double y;

  /// Normalized cross-correlation of the best match (-1..1).
  final double score;

  /// False: no good match on this frame; [x]/[y] are only the prediction.
  final bool found;
}

/// Follows the plate from frame to frame by template matching (zero-mean
/// normalized cross-correlation), coarse on half-size frames then refined at
/// full size with sub-pixel interpolation. The plate's apparent size doesn't
/// change in a side view, so only its position is searched.
///
/// A big plate is matched on frames halved [_level] times so its radius is
/// at most [_maxWorkingRadius] px (speed); a small one (< ~12 px) loses
/// precision — decode such videos larger ([frameSideFor]).
class PlateTracker {
  PlateTracker._(this.radiusPx, this._r, this._h, this._level, this._maxMisses);

  static const _maxWorkingRadius = 48.0;

  /// Starts on [first], the frame the user marked [seed] on.
  ///
  /// Throws [ArgumentError] when the plate is too small or too close to the
  /// frame's edge to make a template of.
  factory PlateTracker.start(
    GrayFrame first,
    PlateCircle seed, {
    int maxMisses = 15,
  }) {
    final fullR = seed.radius * first.width;
    var level = 0;
    while (fullR / (1 << level) > _maxWorkingRadius &&
        first.width >> (level + 1) >= 64) {
      level++;
    }
    first = _down(first, level);
    final r = fullR / (1 << level);
    final cx = (seed.cx * first.width).round();
    final cy = (seed.cy * first.height).round();
    final h = [
      (r * 1.15).ceil(),
      cx,
      first.width - 1 - cx,
      cy,
      first.height - 1 - cy,
    ].reduce(math.min);
    if (h < 6) {
      throw ArgumentError('Plate too small or too close to the frame edge');
    }
    final t = PlateTracker._(fullR, r, h, level, maxMisses);
    t._setTemplate(_patch(first, cx, cy, h));
    t._px = t._lastX = cx.toDouble();
    t._py = t._lastY = cy.toDouble();
    t._lastT = first.tMs;
    return t;
  }

  /// The long side (px) to decode frames at so a plate of [plateRadius]
  /// (fraction of the width) is ~30 px in radius.
  static int frameSideFor(
    PlateCircle seed, {
    required int videoWidth,
    required int videoHeight,
  }) {
    final longOverWidth = math.max(videoWidth, videoHeight) / videoWidth;
    final side = 30 / (seed.radius / longOverWidth);
    return side.round().clamp(160, 960);
  }

  static const minScore = 0.55;
  static const reacquireScore = 0.65;
  static const _widenPerMiss = 0.15;
  static const _maxWiden = 12;
  static const _coastDamping = 0.7;
  static const _updateScore = 0.75;
  static const _updateRate = 0.15;

  /// Plate radius in pixels of the frames given (full size).
  final double radiusPx;

  /// Radius and template half-size at the working level.
  final double _r;
  final int _h;
  final int _level;
  int get _scale => 1 << _level;
  final int _maxMisses;
  late Float64List _template;

  /// [_template] ready to match, full and half size: made once per change.
  late _Matcher _full, _half;

  /// Where the plate's centre is in [_template], from the template's own
  /// centre. Each blend copies a patch from the nearest whole pixel, so the
  /// template creeps off the plate (up to 4 px over three slow reps on
  /// synthetic video): followed here and put back in the position reported.
  /// (Blending an interpolated patch instead softens it: snatches were lost.)
  double _creepX = 0, _creepY = 0;
  double _px = 0, _py = 0;
  double _lastX = 0, _lastY = 0;
  double _vx = 0, _vy = 0;
  int _lastT = 0;
  int _misses = 0;

  /// Too many frames in a row without the plate: stop tracking.
  bool get isLost => _misses > _maxMisses;

  int _frames = 0, _found = 0, _missTotal = 0, _longestMiss = 0;
  double _scoreSum = 0, _minFoundScore = 1;

  /// How the tracking went, for diagnostics (small scalars only).
  Map<String, Object?> get stats => {
    'frames': _frames,
    'found': _found,
    'misses': _missTotal,
    'longestMissStreak': _longestMiss,
    'meanScore': _found == 0 ? null : _round3(_scoreSum / _found),
    'minFoundScore': _found == 0 ? null : _round3(_minFoundScore),
    'level': _level,
    'workingRadiusPx': _round3(_r),
  };

  static double _round3(double v) => (v * 1000).roundToDouble() / 1000;

  static GrayFrame _down(GrayFrame f, int level) {
    for (var i = 0; i < level; i++) {
      f = f.half;
    }
    return f;
  }

  /// The first sample: the marked position.
  PlateSample get seedSample => PlateSample(
    tMs: _lastT,
    x: _lastX * _scale,
    y: _lastY * _scale,
    score: 1,
    found: true,
  );

  PlateSample track(GrayFrame full) {
    final frame = _down(full, _level);
    _frames++;
    final dt = math.max(1, frame.tMs - _lastT);
    final predX = _px + _vx * dt;
    final predY = _py + _vy * dt;

    // Coarse: half size, every other template pixel.
    final half = frame.half;
    // Missing (blur in a fast pull): the search widens with every miss, so
    // the plate is found again where it really is (a snatch ends far from
    // where the pull was heading) — each miss used to lose it for good.
    final widen = math.min(_misses, _maxWiden);
    final r2 = math.max(3, (0.2 * _r + _widenPerMiss * _r * widen).ceil());
    final c2x = (predX / 2).round(), c2y = (predY / 2).round();
    var best2 = -2.0;
    var b2x = c2x, b2y = c2y;
    for (var y = c2y - r2; y <= c2y + r2; y++) {
      for (var x = c2x - r2; x <= c2x + r2; x++) {
        final s = _half.ncc(half, x, y);
        if (s > best2) {
          best2 = s;
          b2x = x;
          b2y = y;
        }
      }
    }

    // Fine: full size, uphill from the coarse match (±2 px). Ends
    // with every neighbour of the best place scored, for the sub-pixel fit.
    final scores = <int, double>{};
    double at(int x, int y) => scores[_key(x, y)] ??= _full.ncc(frame, x, y);
    var bx = 2 * b2x, by = 2 * b2y;
    var best = at(bx, by);
    for (var step = 0; step < 4; step++) {
      final fromX = bx, fromY = by;
      for (var y = fromY - 1; y <= fromY + 1; y++) {
        for (var x = fromX - 1; x <= fromX + 1; x++) {
          final s = at(x, y);
          // Never further than the coarse match's own uncertainty: climbing
          // on let tracks slide off in a snatch.
          if (s > best &&
              (x - 2 * b2x).abs() <= 2 &&
              (y - 2 * b2y).abs() <= 2) {
            (best, bx, by) = (s, x, y);
          }
        }
      }
      if (bx == fromX && by == fromY) break;
    }

    // Coming back after misses needs a clearer match: the wide search also
    // passes over other plates.
    if (best < (_misses > 0 ? reacquireScore : minScore)) {
      _misses++;
      _missTotal++;
      _longestMiss = math.max(_longestMiss, _misses);
      _px = predX;
      _py = predY;
      // The bar slows down while unseen: coasting at full speed carried the
      // guess far past it.
      _vx *= _coastDamping;
      _vy *= _coastDamping;
      return PlateSample(
        tMs: frame.tMs,
        x: (predX + _creepX) * _scale,
        y: (predY + _creepY) * _scale,
        score: best,
        found: false,
      );
    }

    double sub(double? a, double c, double? b) {
      // -2: that neighbour is off the frame.
      if (a == null || b == null || a < -1 || b < -1) return 0;
      final d = a - 2 * c + b;
      return d >= 0 ? 0 : (0.5 * (a - b) / d).clamp(-0.5, 0.5);
    }

    final x =
        bx + sub(scores[_key(bx - 1, by)], best, scores[_key(bx + 1, by)]);
    final y =
        by + sub(scores[_key(bx, by - 1)], best, scores[_key(bx, by + 1)]);
    final gap = math.max(1, frame.tMs - _lastT);
    _vx = (x - _lastX) / gap;
    _vy = (y - _lastY) / gap;
    _px = _lastX = x;
    _py = _lastY = y;
    _lastT = frame.tMs;
    _misses = 0;
    final plateX = x + _creepX, plateY = y + _creepY;
    if (best > _updateScore && _blendTemplate(frame, bx, by)) {
      _creepX += (x - bx) * _updateRate;
      _creepY += (y - by) * _updateRate;
    }
    _found++;
    _scoreSum += best;
    _minFoundScore = math.min(_minFoundScore, best);
    return PlateSample(
      tMs: frame.tMs,
      x: plateX * _scale,
      y: plateY * _scale,
      score: best,
      found: true,
    );
  }

  static int _key(int x, int y) => (y << 16) ^ (x & 0xffff);

  static Float64List _patch(GrayFrame f, int cx, int cy, int h) {
    final n = 2 * h + 1;
    final out = Float64List(n * n);
    for (var j = 0; j < n; j++) {
      final row = (cy - h + j) * f.width + cx - h;
      for (var i = 0; i < n; i++) {
        out[j * n + i] = f.pixels[row + i].toDouble();
      }
    }
    return out;
  }

  /// False when the patch leaves the frame (nothing blended).
  bool _blendTemplate(GrayFrame f, int cx, int cy) {
    if (cx - _h < 0 ||
        cy - _h < 0 ||
        cx + _h >= f.width ||
        cy + _h >= f.height) {
      return false;
    }
    final p = _patch(f, cx, cy, _h);
    for (var i = 0; i < p.length; i++) {
      _template[i] += (p[i] - _template[i]) * _updateRate;
    }
    _setTemplate(_template);
    return true;
  }

  void _setTemplate(Float64List template) {
    _template = template;
    _full = _Matcher(template, _h, 1);
    final h2 = _h ~/ 2;
    _half = _Matcher(_halveTemplate(), h2, h2 > 10 ? 2 : 1);
  }

  Float64List _halveTemplate() {
    final n = 2 * _h + 1;
    final h2 = _h ~/ 2;
    final m = 2 * h2 + 1;
    final out = Float64List(m * m);
    // Centre pixel of the half template = centre of the full one.
    for (var j = 0; j < m; j++) {
      for (var i = 0; i < m; i++) {
        final sx = _h + 2 * (i - h2), sy = _h + 2 * (j - h2);
        var sum = 0.0, count = 0;
        for (var dy = 0; dy < 2; dy++) {
          for (var dx = 0; dx < 2; dx++) {
            final x = sx + dx, y = sy + dy;
            if (x < n && y < n) {
              sum += _template[y * n + x];
              count++;
            }
          }
        }
        out[j * m + i] = sum / count;
      }
    }
    return out;
  }
}

/// A template (size 2h+1) to compare with many places: its mean is taken out
/// and its norm computed once, not at every place.
class _Matcher {
  factory _Matcher(Float64List t, int h, int stride) {
    final n = 2 * h + 1;
    final m = (n + stride - 1) ~/ stride;
    final zero = Float64List(m * m);
    var sum = 0.0, k = 0;
    for (var j = 0; j < n; j += stride) {
      for (var i = 0; i < n; i += stride) {
        sum += zero[k++] = t[j * n + i];
      }
    }
    final mean = sum / zero.length;
    var variance = 0.0;
    for (k = 0; k < zero.length; k++) {
      zero[k] -= mean;
      variance += zero[k] * zero[k];
    }
    return _Matcher._(zero, variance, h, stride);
  }
  _Matcher._(this._zero, this._variance, this._h, this._stride);

  final Float64List _zero;
  final double _variance;
  final int _h, _stride;

  /// Zero-mean NCC centred at ([cx], [cy]) in [f]; -2 when the window leaves
  /// the frame.
  double ncc(GrayFrame f, int cx, int cy) {
    final h = _h, stride = _stride;
    if (cx - h < 0 || cy - h < 0 || cx + h >= f.width || cy + h >= f.height) {
      return -2;
    }
    final px = f.pixels, zero = _zero;
    var sf = 0, sff = 0, k = 0;
    var cov = 0.0;
    for (var y = cy - h; y <= cy + h; y += stride) {
      final row = y * f.width;
      for (var i = row + cx - h; i <= row + cx + h; i += stride) {
        final a = px[i];
        sf += a;
        sff += a * a;
        cov += a * zero[k++];
      }
    }
    final varF = sff - sf * sf / k;
    if (varF <= 1e-6 || _variance <= 1e-6) return 0;
    return cov / math.sqrt(varF * _variance);
  }
}
