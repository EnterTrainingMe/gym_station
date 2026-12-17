import 'dart:math' as math;

/// Signal helpers for the bar trace.
abstract final class BarSignal {
  /// Linear interpolation of ([times], [values]) on a uniform grid from
  /// times.first stepping [dtMs]. [times] must be increasing.
  static List<double> resample(
    List<int> times,
    List<double> values,
    double dtMs,
  ) {
    final out = <double>[];
    if (times.isEmpty) return out;
    var k = 0;
    for (var t = times.first.toDouble(); t <= times.last; t += dtMs) {
      while (k < times.length - 2 && times[k + 1] < t) {
        k++;
      }
      final t0 = times[k], t1 = times[math.min(k + 1, times.length - 1)];
      final v0 = values[k], v1 = values[math.min(k + 1, values.length - 1)];
      out.add(t1 == t0 ? v0 : v0 + (v1 - v0) * (t - t0) / (t1 - t0));
    }
    return out;
  }

  /// Zero-phase 2nd-order Butterworth low-pass (forward + backward, so 4th
  /// order and no time shift): the standard smoothing before differentiating
  /// a barbell displacement. The ends are padded by odd reflection.
  static List<double> lowPass(
    List<double> x, {
    required double fs,
    double fc = 10,
  }) {
    if (x.length < 4 || fc >= fs / 2.2) return List.of(x);
    final k = math.tan(math.pi * fc / fs);
    final norm = 1 / (1 + math.sqrt2 * k + k * k);
    final b0 = k * k * norm, b1 = 2 * b0, b2 = b0;
    final a1 = 2 * (k * k - 1) * norm;
    final a2 = (1 - math.sqrt2 * k + k * k) * norm;

    List<double> run(List<double> s) {
      final y = List<double>.filled(s.length, 0);
      var x1 = s.first, x2 = s.first, y1 = s.first, y2 = s.first;
      for (var i = 0; i < s.length; i++) {
        final v = b0 * s[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1;
        x1 = s[i];
        y2 = y1;
        y1 = v;
        y[i] = v;
      }
      return y;
    }

    final pad = math.min(x.length - 1, fs.round());
    final padded = [
      for (var i = pad; i >= 1; i--) 2 * x.first - x[i],
      ...x,
      for (var i = x.length - 2; i >= x.length - 1 - pad; i--)
        2 * x.last - x[i],
    ];
    final once = run(padded).reversed.toList();
    final twice = run(once).reversed.toList();
    return twice.sublist(pad, pad + x.length);
  }

  /// Central-difference derivative per second, sampled every [dtMs].
  static List<double> derivative(List<double> x, double dtMs) {
    final n = x.length;
    if (n < 2) return List.filled(n, 0);
    final dt = dtMs / 1000;
    return [
      for (var i = 0; i < n; i++)
        i == 0
            ? (x[1] - x[0]) / dt
            : i == n - 1
            ? (x[n - 1] - x[n - 2]) / dt
            : (x[i + 1] - x[i - 1]) / (2 * dt),
    ];
  }
}
