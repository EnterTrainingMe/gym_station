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
    t._template = _patch(first, cx, cy, h);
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
      f = f.halved();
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
    final half = frame.halved();
    final h2 = _h ~/ 2;
    final t2 = _halveTemplate();
    final stride2 = h2 > 10 ? 2 : 1;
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
        final s = _ncc(half, t2, h2, x, y, stride2);
        if (s > best2) {
          best2 = s;
          b2x = x;
          b2y = y;
        }
      }
    }

    // Fine: full size around the coarse match.
    final scores = <int, double>{};
    var best = -2.0;
    var bx = 2 * b2x, by = 2 * b2y;
    for (var y = 2 * b2y - 2; y <= 2 * b2y + 2; y++) {
      for (var x = 2 * b2x - 2; x <= 2 * b2x + 2; x++) {
        final s = _ncc(frame, _template, _h, x, y, 1);
        scores[_key(x, y)] = s;
        if (s > best) {
          best = s;
          bx = x;
          by = y;
        }
      }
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
        x: predX * _scale,
        y: predY * _scale,
        score: best,
        found: false,
      );
    }

    double sub(double? a, double c, double? b) {
      if (a == null || b == null) return 0;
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
    if (best > _updateScore) _blendTemplate(frame, bx, by);
    _found++;
    _scoreSum += best;
    _minFoundScore = math.min(_minFoundScore, best);
    return PlateSample(
      tMs: frame.tMs,
      x: x * _scale,
      y: y * _scale,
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

  void _blendTemplate(GrayFrame f, int cx, int cy) {
    if (cx - _h < 0 ||
        cy - _h < 0 ||
        cx + _h >= f.width ||
        cy + _h >= f.height) {
      return;
    }
    final p = _patch(f, cx, cy, _h);
    for (var i = 0; i < p.length; i++) {
      _template[i] += (p[i] - _template[i]) * _updateRate;
    }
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

  /// Zero-mean NCC of [t] (size 2h+1) centred at ([cx], [cy]) in [f]; -2 when
  /// the window leaves the frame.
  static double _ncc(
    GrayFrame f,
    Float64List t,
    int h,
    int cx,
    int cy,
    int stride,
  ) {
    if (cx - h < 0 || cy - h < 0 || cx + h >= f.width || cy + h >= f.height) {
      return -2;
    }
    final n = 2 * h + 1;
    final px = f.pixels;
    var sf = 0.0, sff = 0.0, st = 0.0, stt = 0.0, sft = 0.0;
    var count = 0;
    for (var j = 0; j < n; j += stride) {
      final row = (cy - h + j) * f.width + cx - h;
      final trow = j * n;
      for (var i = 0; i < n; i += stride) {
        final a = px[row + i].toDouble();
        final b = t[trow + i];
        sf += a;
        sff += a * a;
        st += b;
        stt += b * b;
        sft += a * b;
        count++;
      }
    }
    final varF = sff - sf * sf / count;
    final varT = stt - st * st / count;
    if (varF <= 1e-6 || varT <= 1e-6) return 0;
    return (sft - sf * st / count) / math.sqrt(varF * varT);
  }
}
