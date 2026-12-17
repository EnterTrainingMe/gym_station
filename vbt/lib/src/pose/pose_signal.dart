import 'dart:math' as math;

/// 1-D signal helpers shared by rep counting ([PoseMetrics]) and set-range
/// detection ([SetRangeDetector]). Pure Dart.
abstract final class PoseSignal {
  /// 3-point moving average that skips NaN (missing) samples, then fills the
  /// gaps by holding the previous value so the zigzag sees a continuous line.
  static List<double> smooth(List<double> raw) {
    final out = List<double>.filled(raw.length, double.nan);
    for (var i = 0; i < raw.length; i++) {
      var sum = 0.0, n = 0;
      for (
        var j = math.max(0, i - 1);
        j <= math.min(raw.length - 1, i + 1);
        j++
      ) {
        if (!raw[j].isNaN) {
          sum += raw[j];
          n++;
        }
      }
      if (n > 0) out[i] = sum / n;
    }
    double? last;
    for (var i = 0; i < out.length; i++) {
      if (out[i].isNaN) {
        if (last != null) out[i] = last;
      } else {
        last = out[i];
      }
    }
    // Leading gap: back-fill from the first real value.
    final firstReal = out.indexWhere((v) => !v.isNaN);
    if (firstReal > 0) {
      for (var i = 0; i < firstReal; i++) {
        out[i] = out[firstReal];
      }
    }
    return out;
  }

  /// Indices of the alternating local maxima/minima of [s] that swing by at
  /// least [delta] (zigzag / hysteresis filter). The final pending extremum
  /// is included.
  static List<int> turningPoints(List<double> s, double delta) {
    final pts = <int>[];
    var hi = 0, lo = 0;
    int dir = 0; // 1 = rising (tracking a max), -1 = falling, 0 = undecided
    for (var i = 1; i < s.length; i++) {
      final v = s[i];
      if (dir == 0) {
        if (v > s[lo] + delta) {
          pts.add(lo);
          dir = 1;
          hi = i;
        } else if (v < s[hi] - delta) {
          pts.add(hi);
          dir = -1;
          lo = i;
        } else {
          if (v > s[hi]) hi = i;
          if (v < s[lo]) lo = i;
        }
      } else if (dir == 1) {
        if (v > s[hi]) {
          hi = i;
        } else if (v < s[hi] - delta) {
          pts.add(hi);
          dir = -1;
          lo = i;
        }
      } else {
        if (v < s[lo]) {
          lo = i;
        } else if (v > s[lo] + delta) {
          pts.add(lo);
          dir = 1;
          hi = i;
        }
      }
    }
    if (dir == 1) pts.add(hi);
    if (dir == -1) pts.add(lo);
    return pts;
  }
}
