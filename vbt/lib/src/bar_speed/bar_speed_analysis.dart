import 'dart:math' as math;

import 'package:meta/meta.dart';

import 'bar_signal.dart';
import 'plate_tracker.dart';

/// One concentric (upward) phase of the bar: a rep, VBT-style.
@immutable
class BarSpeedRep {
  const BarSpeedRep({
    required this.startMs,
    required this.peakMs,
    required this.endMs,
    required this.meanVelocity,
    required this.meanPropulsiveVelocity,
    required this.peakVelocity,
    required this.romM,
    required this.pathDriftM,
    this.eccentricMs,
    this.maxTiltDeg,
  });

  final int startMs;

  /// When [peakVelocity] was reached.
  final int peakMs;
  final int endMs;

  /// Mean concentric velocity (m/s): the number VBT load tables use.
  final double meanVelocity;

  /// Mean velocity until the bar decelerates faster than gravity (m/s), the
  /// propulsive phase — the fairer number for light, fast lifts.
  final double meanPropulsiveVelocity;
  final double peakVelocity;

  /// Vertical travel of the concentric phase (m).
  final double romM;

  /// Horizontal spread of the bar during the concentric phase (m).
  final double pathDriftM;

  /// Duration of the descent before this rep (ms), when there was one.
  final int? eccentricMs;

  /// Front view only: the bar's largest tilt during the upward phase (deg,
  /// signed: positive = the end on the right of the picture is lower).
  final double? maxTiltDeg;

  BarSpeedRep withTilt(double? deg) => BarSpeedRep(
    startMs: startMs,
    peakMs: peakMs,
    endMs: endMs,
    meanVelocity: meanVelocity,
    meanPropulsiveVelocity: meanPropulsiveVelocity,
    peakVelocity: peakVelocity,
    romM: romM,
    pathDriftM: pathDriftM,
    eccentricMs: eccentricMs,
    maxTiltDeg: deg,
  );

  int get durationMs => endMs - startMs;

  /// Every distance and speed ×[f] (another plate size: same pixels).
  BarSpeedRep scaled(double f) => BarSpeedRep(
    startMs: startMs,
    peakMs: peakMs,
    endMs: endMs,
    meanVelocity: meanVelocity * f,
    meanPropulsiveVelocity: meanPropulsiveVelocity * f,
    peakVelocity: peakVelocity * f,
    romM: romM * f,
    pathDriftM: pathDriftM * f,
    eccentricMs: eccentricMs,
    maxTiltDeg: maxTiltDeg,
  );
  int get timeToPeakMs => peakMs - startMs;

  factory BarSpeedRep.fromJson(Map<String, dynamic> json) => BarSpeedRep(
    startMs: (json['startMs'] as num).toInt(),
    peakMs: (json['peakMs'] as num).toInt(),
    endMs: (json['endMs'] as num).toInt(),
    meanVelocity: (json['mv'] as num).toDouble(),
    meanPropulsiveVelocity: (json['mpv'] as num).toDouble(),
    peakVelocity: (json['pv'] as num).toDouble(),
    romM: (json['rom'] as num).toDouble(),
    pathDriftM: (json['drift'] as num).toDouble(),
    eccentricMs: (json['eccMs'] as num?)?.toInt(),
    maxTiltDeg: (json['tilt'] as num?)?.toDouble(),
  );

  Map<String, dynamic> toJson() => {
    'startMs': startMs,
    'peakMs': peakMs,
    'endMs': endMs,
    'mv': _round(meanVelocity, 3),
    'mpv': _round(meanPropulsiveVelocity, 3),
    'pv': _round(peakVelocity, 3),
    'rom': _round(romM, 4),
    'drift': _round(pathDriftM, 4),
    'eccMs': ?eccentricMs,
    'tilt': ?(maxTiltDeg == null ? null : _round(maxTiltDeg!, 2)),
  };
}

/// Bar speed of one set from the tracked plate: the smoothed bar path
/// (uniformly sampled, metres, height up from the first sample) and its
/// vertical velocity, plus the reps found in it.
///
/// Metres come from the plate: [plateDiameterM] across = the tracked radius
/// ×2 in pixels. Only right when the camera faces the plate square-on (side
/// view) and doesn't move.
@immutable
class BarSpeedAnalysis {
  const BarSpeedAnalysis({
    this.version = currentVersion,
    required this.seed,
    required this.seedMs,
    required this.plateDiameterM,
    required this.startMs,
    required this.stepMs,
    required this.height,
    required this.horizontal,
    required this.velocity,
    required this.reps,
    required this.trackedFraction,
    this.view = 'side',
    this.mode = 'manual',
    this.frameAspect,
    this.barSpan,
    this.tilt,
    this.diagnostics,
    this.feedback,
    this.scaleSource = 'plate',
    this.unseen = const [],
  });

  static const currentVersion = 1;

  /// A standard bumper / competition plate.
  static const defaultPlateDiameterM = 0.45;

  /// A men's Olympic / power bar, sleeve end to sleeve end (women's: 2.01).
  static const defaultBarLengthM = 2.2;

  /// Velocity below this (m/s) is "not moving up".
  static const _movingVelocity = 0.05;
  static const _minRomM = 0.08;
  static const _minPeakVelocity = 0.15;
  static const _gravity = 9.81;

  final int version;

  /// Where the user marked the plate, and on which frame (ms).
  final PlateCircle seed;
  final int seedMs;
  final double plateDiameterM;

  /// Time of the first sample (ms) and the step between samples.
  final int startMs;
  final double stepMs;

  /// Bar height (m, up) and horizontal position (m, right) per sample.
  final List<double> height;
  final List<double> horizontal;

  /// Vertical velocity (m/s, up) per sample.
  final List<double> velocity;
  final List<BarSpeedRep> reps;

  /// Share of frames where the plate was really found (0..1).
  final double trackedFraction;

  /// `side` (one plate) or `front` (both plates: [tilt] is measured, and
  /// [horizontal] is sideways instead of forward/back).
  final String view;

  /// `auto` (plate found by the app) or `manual` (marked by the user).
  final String mode;

  /// Width / height of the tracked frames: maps metres back onto the video
  /// ([positionAt]). Null in results stored before it existed.
  final double? frameAspect;

  /// Front view: distance between the two plate centres (fraction of the
  /// frame width), to draw the bar.
  final double? barSpan;

  /// Front view: bar tilt (deg) per sample, same sign as
  /// [BarSpeedRep.maxTiltDeg].
  final List<double>? tilt;

  /// How it was measured (detection candidates, tracker stats, timings,
  /// device...), for debugging. Never used by the maths.
  final Map<String, Object?>? diagnostics;

  /// The user's rating of these numbers (rating, comment, readings from a
  /// VBT device...), defined by the app. Travels with the numbers it rates,
  /// and is dropped when they are re-measured.
  final Map<String, Object?>? feedback;

  /// What [plateDiameterM] measures: `plate` (the tracked plate's diameter)
  /// or `bar` (the bar's length end to end — front / back view, plates
  /// edge-on). The maths are the same: a known length in the picture.
  final String scaleSource;

  /// When the tracked plate / bar wasn't seen (ms, from–to): the numbers
  /// there are filled in between the moments it was. Drawn differently over
  /// the video so the user sees where the tracking guessed.
  final List<(int, int)> unseen;

  /// Whether [tMs] falls in an [unseen] period.
  bool isUnseenAt(int tMs) => unseen.any((u) => tMs >= u.$1 && tMs <= u.$2);

  /// [reps] grouped into lifts (indexes): a rep belongs to the previous one's
  /// lift when the bar didn't come back to the bottom quarter of its rise between them — a
  /// clean & jerk is a pull, standing up from the catch and the jerk; a snatch
  /// a pull and standing up. Squats, presses, pulls go back down every rep:
  /// one rep per lift.
  List<List<int>> get lifts {
    final out = <List<int>>[];
    double hAt(int ms) =>
        height[((ms - startMs) / stepMs).round().clamp(0, height.length - 1)];
    double? base, top;
    for (var i = 0; i < reps.length; i++) {
      final r = reps[i];
      if (out.isNotEmpty && base != null && top != null) {
        final from = ((reps[i - 1].endMs - startMs) / stepMs).round();
        final to = ((r.startMs - startMs) / stepMs).round();
        var low = double.infinity;
        for (
          var k = math.max(0, from);
          k <= math.min(height.length - 1, to);
          k++
        ) {
          low = math.min(low, height[k]);
        }
        if (low.isFinite && low > base + _liftDropShare * (top - base)) {
          out.last.add(i);
          top = math.max(top, hAt(r.endMs));
          continue;
        }
      }
      out.add([i]);
      base = hAt(r.startMs);
      top = hAt(r.endMs);
    }
    return out;
  }

  /// A new lift starts only once the bar came back to the bottom quarter of
  /// the rise (a squat clean is caught well below halfway: 795).
  static const _liftDropShare = 0.25;

  /// Rise of a lift: its top minus where it started (m).
  double liftRiseM(List<int> lift) {
    double hAt(int ms) =>
        height[((ms - startMs) / stepMs).round().clamp(0, height.length - 1)];
    final start = hAt(reps[lift.first].startMs);
    return lift.map((i) => hAt(reps[i].endMs)).reduce(math.max) - start;
  }

  /// Share of [rep]'s time (0..1) when the plate / bar wasn't seen.
  double unseenShareOf(BarSpeedRep rep) {
    if (rep.durationMs <= 0) return 0;
    var ms = 0;
    for (final (a, b) in unseen) {
      ms += math.max(0, math.min(b, rep.endMs) - math.max(a, rep.startMs));
    }
    return (ms / rep.durationMs).clamp(0.0, 1.0);
  }

  /// [rep]'s numbers are partly filled in: its peak came while the plate
  /// wasn't seen, or it was unseen for [_guessedShare] of the rep (snatch
  /// pulls: blur at the fastest moment).
  bool isPartlyGuessed(BarSpeedRep rep) =>
      isUnseenAt(rep.peakMs) || unseenShareOf(rep) >= _guessedShare;

  static const _guessedShare = 0.3;

  /// A gap between found samples longer than this (ms) is "unseen".
  static const _unseenGapMs = 100;

  BarSpeedAnalysis withFeedback(Map<String, Object?> feedback) =>
      _copy(feedback: feedback);

  /// The numbers changed (plate size): the old rating no longer applies.
  BarSpeedAnalysis withoutFeedback() => BarSpeedAnalysis(
    version: version,
    seed: seed,
    seedMs: seedMs,
    plateDiameterM: plateDiameterM,
    startMs: startMs,
    stepMs: stepMs,
    height: height,
    horizontal: horizontal,
    velocity: velocity,
    reps: reps,
    trackedFraction: trackedFraction,
    view: view,
    mode: mode,
    frameAspect: frameAspect,
    barSpan: barSpan,
    tilt: tilt,
    diagnostics: diagnostics,
    scaleSource: scaleSource,
    unseen: unseen,
  );

  /// Where the tracked point is on the picture at sample [i] (0..1 of width
  /// and height); null without [frameAspect]. [seed] is the first sample.
  (double, double)? positionAt(int i) {
    final aspect = frameAspect;
    if (aspect == null || i < 0 || i >= height.length) return null;
    final widthPerM = 2 * seed.radius / plateDiameterM;
    return (
      seed.cx + (horizontal[i] - horizontal.first) * widthPerM,
      seed.cy - (height[i] - height.first) * widthPerM * aspect,
    );
  }

  BarSpeedAnalysis withDiagnostics(Map<String, Object?> extra) =>
      _copy(diagnostics: {...?diagnostics, ...extra});

  BarSpeedAnalysis _copy({
    double? plateDiameterM,
    List<double>? height,
    List<double>? horizontal,
    List<double>? velocity,
    List<BarSpeedRep>? reps,
    Map<String, Object?>? diagnostics,
    Map<String, Object?>? feedback,
  }) => BarSpeedAnalysis(
    version: version,
    seed: seed,
    seedMs: seedMs,
    plateDiameterM: plateDiameterM ?? this.plateDiameterM,
    startMs: startMs,
    stepMs: stepMs,
    height: height ?? this.height,
    horizontal: horizontal ?? this.horizontal,
    velocity: velocity ?? this.velocity,
    reps: reps ?? this.reps,
    trackedFraction: trackedFraction,
    view: view,
    mode: mode,
    frameAspect: frameAspect,
    barSpan: barSpan,
    tilt: tilt,
    diagnostics: diagnostics ?? this.diagnostics,
    feedback: feedback ?? this.feedback,
    scaleSource: scaleSource,
    unseen: unseen,
  );

  bool get isCurrent => version == currentVersion;

  /// The same tracking read with another plate diameter: metres scale
  /// linearly with it. Rep detection keeps the original thresholds (a plate
  /// size typo shouldn't add or drop reps).
  BarSpeedAnalysis withPlateDiameter(double diameterM) {
    final f = diameterM / plateDiameterM;
    return _copy(
      plateDiameterM: diameterM,
      height: [for (final v in height) v * f],
      horizontal: [for (final v in horizontal) v * f],
      velocity: [for (final v in velocity) v * f],
      reps: [for (final r in reps) r.scaled(f)],
    );
  }

  /// This measurement on the timeline of the same video trimmed to
  /// [fromMs]..[toMs]: samples and whole reps inside it, times from [fromMs].
  /// Null when no whole rep is left (measure the trimmed file instead).
  BarSpeedAnalysis? cut(int fromMs, int toMs) {
    final first = math.max(0, ((fromMs - startMs) / stepMs).ceil());
    final last = math.min(
      velocity.length - 1,
      ((toMs - startMs) / stepMs).floor(),
    );
    final kept = [
      for (final r in reps)
        if (r.startMs >= fromMs && r.endMs <= toMs) r,
    ];
    if (kept.isEmpty || last <= first) return null;
    List<double> part(List<double> v) => v.sublist(first, last + 1);
    final at = positionAt(first);
    return BarSpeedAnalysis.fromJson({
      ...toJson(),
      // [positionAt] counts from the first sample: the seed moves there.
      if (at != null) 'seed': {'cx': at.$1, 'cy': at.$2, 'r': seed.radius},
      'seedMs': math.max(0, seedMs - fromMs),
      'startMs': timeAt(first) - fromMs,
      'h': part(height),
      'x': part(horizontal),
      'v': part(velocity),
      if (tilt != null) 'tilt': part(tilt!),
      'reps': [
        for (final r in kept)
          {
            ...r.toJson(),
            'startMs': r.startMs - fromMs,
            'peakMs': r.peakMs - fromMs,
            'endMs': r.endMs - fromMs,
          },
      ],
      'diag': {...?diagnostics, 'cutFromMs': fromMs},
    });
  }

  int get endMs => timeAt(velocity.length - 1);
  int timeAt(int i) => startMs + (i * stepMs).round();

  /// The sample index at [ms], clamped.
  int indexAt(int ms) => ((ms - startMs) / stepMs).round().clamp(
    0,
    math.max(0, velocity.length - 1),
  );

  /// Why these numbers can't be a barbell (a track that slid onto something
  /// else, a wrong scale), or null when they can: peak > 4 m/s (a snatch
  /// tops out around 2), a rep's range > 2 m, or any speed > 6 m/s.
  String? get implausibility {
    for (final (i, r) in reps.indexed) {
      if (r.peakVelocity > 4) {
        return 'rep ${i + 1} peak ${r.peakVelocity.toStringAsFixed(1)} m/s';
      }
      if (r.romM > 2) {
        return 'rep ${i + 1} range ${r.romM.toStringAsFixed(2)} m';
      }
    }
    final fastest = velocity.fold(0.0, (m, v) => math.max(m, v.abs()));
    return fastest > 6 ? 'speed ${fastest.toStringAsFixed(1)} m/s' : null;
  }

  /// How much slower the last rep was than the fastest (%, mean velocity).
  /// Null with fewer than 2 reps.
  double? get velocityLossPercent {
    if (reps.length < 2) return null;
    final best = reps.map((r) => r.meanVelocity).reduce(math.max);
    if (best <= 0) return null;
    return ((best - reps.last.meanVelocity) / best * 100).clamp(0.0, 100.0);
  }

  /// Per rep, how much slower than the fastest rep so far (%).
  List<double> get repLossPercents {
    var best = 0.0;
    return [
      for (final r in reps)
        () {
          best = math.max(best, r.meanVelocity);
          return best <= 0 ? 0.0 : (best - r.meanVelocity) / best * 100;
        }(),
    ];
  }

  /// Builds the analysis from the tracker's samples (pixels of frames whose
  /// plate radius is [radiusPx]). Null when fewer than 1 s was tracked.
  static BarSpeedAnalysis? compute({
    required List<PlateSample> samples,
    required double radiusPx,
    required PlateCircle seed,
    required int seedMs,
    double plateDiameterM = defaultPlateDiameterM,
    List<(int, double)>? tiltSamples,
    String view = 'side',
    String mode = 'manual',
    double? frameAspect,
    double? barSpan,
    String scaleSource = 'plate',
    Map<String, Object?>? diagnostics,
  }) {
    final found = [
      for (final s in samples)
        if (s.found) s,
    ]..sort((a, b) => a.tMs.compareTo(b.tMs));
    final unique = <PlateSample>[];
    for (final s in found) {
      if (unique.isEmpty || s.tMs > unique.last.tMs) unique.add(s);
    }
    if (unique.length < 3 || unique.last.tMs - unique.first.tMs < 1000) {
      return null;
    }

    final times = [for (final s in unique) s.tMs];
    final gaps = [
      for (var i = 1; i < times.length; i++) times[i] - times[i - 1],
    ]..sort();
    final stepMs = gaps[gaps.length ~/ 2].toDouble().clamp(8.0, 50.0);
    final fs = 1000 / stepMs;
    final mPerPx = plateDiameterM / (2 * radiusPx);
    final x0 = unique.first.x, y0 = unique.first.y;
    final rawH = [for (final s in unique) (y0 - s.y) * mPerPx];
    final rawX = [for (final s in unique) (s.x - x0) * mPerPx];
    final height = BarSignal.lowPass(
      BarSignal.resample(times, rawH, stepMs),
      fs: fs,
    );
    final horizontal = BarSignal.lowPass(
      BarSignal.resample(times, rawX, stepMs),
      fs: fs,
    );
    final velocity = BarSignal.derivative(height, stepMs);
    final startMs = times.first;
    int at(int i) => startMs + (i * stepMs).round();
    List<double>? tilt;
    if (tiltSamples != null && tiltSamples.length >= 3) {
      final sorted = [...tiltSamples]..sort((a, b) => a.$1.compareTo(b.$1));
      final resampled = BarSignal.resample(
        [for (final t in sorted) t.$1],
        [for (final t in sorted) t.$2],
        stepMs,
      );
      // Align on this analysis' grid (it starts at the first found sample).
      final offset = ((startMs - sorted.first.$1) / stepMs).round();
      final raw = BarSignal.lowPass([
        for (var i = 0; i < height.length; i++)
          resampled[(i + offset).clamp(0, resampled.length - 1)],
      ], fs: fs);
      // Relative to the bar at the start (median of the first 0.5 s): a phone
      // not held level tilts the whole picture, not the bar.
      final head = [...raw.take(math.max(1, (500 / stepMs).round()))]..sort();
      final level = head[head.length ~/ 2];
      tilt = [for (final v in raw) v - level];
      diagnostics = {...?diagnostics, 'tiltOffsetDeg': _round(level, 2)};
    }
    var reps = _reps(height, horizontal, velocity, stepMs, at);
    if (tilt != null) {
      final t = tilt;
      reps = [
        for (final r in reps)
          r.withTilt(
            t
                .sublist(
                  ((r.startMs - startMs) / stepMs).round().clamp(
                    0,
                    t.length - 1,
                  ),
                  ((r.endMs - startMs) / stepMs).round().clamp(
                        0,
                        t.length - 1,
                      ) +
                      1,
                )
                .reduce((a, b) => a.abs() >= b.abs() ? a : b),
          ),
      ];
    }

    return BarSpeedAnalysis(
      seed: seed,
      seedMs: seedMs,
      plateDiameterM: plateDiameterM,
      startMs: startMs,
      stepMs: stepMs,
      height: height,
      horizontal: horizontal,
      velocity: velocity,
      reps: reps,
      trackedFraction: samples.isEmpty ? 0 : found.length / samples.length,
      view: view,
      mode: mode,
      frameAspect: frameAspect,
      barSpan: barSpan,
      tilt: tilt,
      diagnostics: diagnostics,
      scaleSource: scaleSource,
      unseen: [
        for (var i = 1; i < unique.length; i++)
          if (unique[i].tMs - unique[i - 1].tMs > _unseenGapMs)
            (unique[i - 1].tMs, unique[i].tMs),
      ],
    );
  }

  static List<BarSpeedRep> _reps(
    List<double> h,
    List<double> x,
    List<double> v,
    double stepMs,
    int Function(int) at,
  ) {
    final n = v.length;
    // Runs of upward movement.
    final runs = <(int, int)>[];
    for (var i = 0; i < n; i++) {
      if (v[i] <= _movingVelocity) continue;
      var j = i;
      while (j + 1 < n && v[j + 1] > _movingVelocity) {
        j++;
      }
      runs.add((i, j));
      i = j;
    }
    // A sticking point can stall the bar (a max grind: seconds under the
    // threshold) without it going back down: such runs are one rep, however
    // long the stall. Two reps always have a descent between them.
    final merged = <(int, int)>[];
    for (final r in runs) {
      if (merged.isNotEmpty) {
        final (s, e) = merged.last;
        var lowest = h[e];
        for (var i = e + 1; i < r.$1; i++) {
          lowest = math.min(lowest, h[i]);
        }
        final between = v.sublist(e + 1, r.$1);
        if (h[e] - lowest < 0.02 &&
            between.every((u) => u > -_movingVelocity)) {
          merged[merged.length - 1] = (s, r.$2);
          continue;
        }
      }
      merged.add(r);
    }

    final reps = <BarSpeedRep>[];
    int? lastEnd;
    // Boundaries where the velocity falls under 0.02 m/s: zero crossings
    // ride the filter's slow tail after a smooth stop (+200 ms on a synthetic
    // squat → mean velocity −18 %), a bigger or relative threshold cuts more
    // of a slow rep (under-reads velocity loss).
    const edge = 0.02;
    for (var (s, e) in merged) {
      while (s > 0 && v[s - 1] > edge) {
        s--;
      }
      while (e < n - 1 && v[e + 1] > edge) {
        e++;
      }
      // A grind hovering just under the threshold splits into runs that all
      // extend to the same crossings: one rep (seen on a real max bench).
      if (lastEnd != null && s <= lastEnd) continue;
      final rom = h[e] - h[s];
      var peak = s;
      for (var i = s; i <= e; i++) {
        if (v[i] > v[peak]) peak = i;
      }
      if (rom < _minRomM || v[peak] < _minPeakVelocity) continue;

      // Propulsive phase: until the bar decelerates faster than gravity.
      final acc = BarSignal.derivative(v.sublist(s, e + 1), stepMs);
      var propEnd = e - s;
      for (var i = peak - s; i < acc.length; i++) {
        if (acc[i] < -_gravity) {
          propEnd = i;
          break;
        }
      }
      final propMs = propEnd * stepMs;
      var minX = x[s], maxX = x[s];
      for (var i = s; i <= e; i++) {
        minX = math.min(minX, x[i]);
        maxX = math.max(maxX, x[i]);
      }
      // Descent before the rep: from the highest point since the last rep.
      int? eccentricMs;
      final from = lastEnd ?? 0;
      if (s - from > 1) {
        var top = from;
        for (var i = from; i < s; i++) {
          if (h[i] > h[top]) top = i;
        }
        // Only while the bar moves down: a pause at the bottom isn't descent.
        var first = top, last = s - 1;
        while (first < s && v[first] >= -_movingVelocity) {
          first++;
        }
        while (last > first && v[last] >= -_movingVelocity) {
          last--;
        }
        if (h[top] - h[s] >= _minRomM && last > first) {
          eccentricMs = at(last) - at(first);
        }
      }
      reps.add(
        BarSpeedRep(
          startMs: at(s),
          peakMs: at(peak),
          endMs: at(e),
          // Displacement over time: a sample mean would weigh the end points
          // (≈ 0 m/s) like whole intervals.
          meanVelocity: rom / ((e - s) * stepMs / 1000),
          meanPropulsiveVelocity: propMs <= 0
              ? 0
              : (h[s + propEnd] - h[s]) / (propMs / 1000),
          peakVelocity: v[peak],
          romM: rom,
          pathDriftM: maxX - minX,
          eccentricMs: eccentricMs,
        ),
      );
      lastEnd = e;
    }
    return reps;
  }

  factory BarSpeedAnalysis.fromJson(Map<String, dynamic> json) {
    List<double> list(String key) => [
      for (final v in json[key] as List) (v as num).toDouble(),
    ];
    return BarSpeedAnalysis(
      version: (json['version'] as num).toInt(),
      seed: PlateCircle.fromJson(json['seed'] as Map<String, dynamic>),
      seedMs: (json['seedMs'] as num).toInt(),
      plateDiameterM: (json['plateDiameterM'] as num).toDouble(),
      startMs: (json['startMs'] as num).toInt(),
      stepMs: (json['stepMs'] as num).toDouble(),
      height: list('h'),
      horizontal: list('x'),
      velocity: list('v'),
      reps: [
        for (final r in json['reps'] as List)
          BarSpeedRep.fromJson(r as Map<String, dynamic>),
      ],
      trackedFraction: (json['tracked'] as num).toDouble(),
      view: json['view'] as String? ?? 'side',
      mode: json['mode'] as String? ?? 'manual',
      frameAspect: (json['aspect'] as num?)?.toDouble(),
      barSpan: (json['barSpan'] as num?)?.toDouble(),
      tilt: json['tilt'] == null ? null : list('tilt'),
      diagnostics: (json['diag'] as Map?)?.cast<String, Object?>(),
      feedback: (json['feedback'] as Map?)?.cast<String, Object?>(),
      scaleSource: json['scale'] as String? ?? 'plate',
      unseen: [
        for (final u in json['unseen'] as List? ?? const [])
          (((u as List)[0] as num).toInt(), (u[1] as num).toInt()),
      ],
    );
  }

  Map<String, dynamic> toJson() => {
    'version': version,
    'seed': seed.toJson(),
    'seedMs': seedMs,
    'plateDiameterM': plateDiameterM,
    'startMs': startMs,
    'stepMs': _round(stepMs, 3),
    'h': [for (final v in height) _round(v, 4)],
    'x': [for (final v in horizontal) _round(v, 4)],
    'v': [for (final v in velocity) _round(v, 3)],
    'reps': [for (final r in reps) r.toJson()],
    'tracked': _round(trackedFraction, 3),
    'view': view,
    'mode': mode,
    'aspect': ?(frameAspect == null ? null : _round(frameAspect!, 4)),
    'barSpan': ?(barSpan == null ? null : _round(barSpan!, 4)),
    'tilt': ?(tilt == null ? null : [for (final v in tilt!) _round(v, 2)]),
    'diag': ?diagnostics,
    'feedback': ?feedback,
    'scale': scaleSource,
    if (unseen.isNotEmpty)
      'unseen': [
        for (final u in unseen) [u.$1, u.$2],
      ],
  };
}

double _round(double v, int digits) {
  final f = math.pow(10, digits).toDouble();
  return (v * f).roundToDouble() / f;
}
