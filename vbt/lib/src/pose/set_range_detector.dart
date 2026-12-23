import 'dart:math' as math;

import 'pose_analysis.dart';
import 'pose_signal.dart';
import 'package:meta/meta.dart';

/// Where the set is inside a recording, padded so the first and last rep are
/// not cut. [trackedSignal] names the joint/axis the reps were read on
/// (e.g. `wrist.y`), for logs.
@immutable
class SetRange {
  const SetRange({
    required this.startMs,
    required this.endMs,
    required this.reps,
    required this.trackedSignal,
  });

  final int startMs;
  final int endMs;
  final int reps;
  final String trackedSignal;

  @override
  String toString() =>
      'SetRange($startMs–$endMs ms, $reps reps on $trackedSignal)';
}

/// Finds the set (first rep → last rep) in a keypoint track, typically the one
/// collected while recording, so the trimmer can preselect it without decoding
/// the video again.
///
/// Measured 2026-11-18 on 9 real set videos (bench, deadlift, squats, OHP, rows,
/// leg press) at 2 fps: median edge error 1.5 s, 15/18 edges within 4 s. Early
/// starts happen when the setup or a passer-by looks like reps. Fixtures:
/// `test/services/video/pose/fixtures/set_range_tracks.json`.
///
/// Method: the wrist, hip and knee midpoints are each read on both axes, every
/// track is resampled to a 500 ms grid, and reps are full zigzag cycles swinging
/// at least [_minSwingTorso] torso lengths. Only *regular* reps count (similar
/// amplitude and period); the longest chain of them wins.
abstract final class SetRangeDetector {
  static const gridMs = 500;

  /// Rescaled visibility (MoveNet 0.15 raw); low on purpose, the zigzag and the
  /// regularity filter absorb the noise.
  static const _minVisibility = 0.25;
  static const _minSwingTorso = 0.3;

  /// Lower when the end is known: small reps count, the ranking does the rest.
  static const _minSwingBeforeDone = 0.15;
  static const _minRepMs = 800;
  static const _maxRepMs = 8000;
  static const _maxGapMs = 6000;
  static const _padMs = 1000;
  static const _horizontalWeight = 0.8;
  static const _minCoverage = 0.6;
  static const _minReps = 2;

  static const _joints = [
    ('wrist', PoseLandmarkIndex.leftWrist, PoseLandmarkIndex.rightWrist),
    ('hip', PoseLandmarkIndex.leftHip, PoseLandmarkIndex.rightHip),
    ('knee', PoseLandmarkIndex.leftKnee, PoseLandmarkIndex.rightKnee),
  ];

  /// [aspectRatio] = video width / height (frames are normalized to it, so x
  /// and y must be put back on one scale before measuring torso lengths).
  /// [durationMs] clamps the padded range; when given, a track covering less
  /// than 60 % of it is rejected (not with [doneAtMs]: in a gym the athlete walks
  /// into view for the set, and out of it).
  /// [doneAtMs] = when the set was marked done, for a recording that also holds
  /// other movement (the set before, loading plates, walking): the set is then
  /// looked for shortly before it, see [_costBeforeDone].
  static SetRange? detect(
    List<PoseFrame> frames, {
    required double aspectRatio,
    int? durationMs,
    int? expectedReps,
    int? doneAtMs,
  }) {
    if (frames.length < 4 || aspectRatio <= 0) return null;
    final sorted = [...frames]..sort((a, b) => a.tMs.compareTo(b.tMs));
    final span = sorted.last.tMs - sorted.first.tMs;
    if (doneAtMs == null &&
        durationMs != null &&
        durationMs > 0 &&
        span < _minCoverage * durationMs) {
      return null;
    }

    final buckets = sorted.last.tMs ~/ gridMs + 1;
    final torso = _medianTorso(sorted, aspectRatio);
    if (torso == null) return null;

    final minReps = math.max(1, math.min(_minReps, expectedReps ?? _minReps));
    final hipX = [
      for (final p in _gridMidpoints(
        sorted,
        buckets,
        PoseLandmarkIndex.leftHip,
        PoseLandmarkIndex.rightHip,
        aspectRatio,
      ))
        p?.x,
    ];
    _Candidate? best;
    var bestCost = double.infinity;
    for (final (name, left, right) in _joints) {
      final points = _gridMidpoints(sorted, buckets, left, right, aspectRatio);
      for (final vertical in [true, false]) {
        final raw = [
          for (final p in points)
            p == null ? double.nan : (vertical ? p.y : p.x),
        ];
        if (raw.where((v) => !v.isNaN).length < 4) continue;
        final signal = PoseSignal.smooth(raw);
        final delta =
            (doneAtMs == null ? _minSwingTorso : _minSwingBeforeDone) * torso;
        final turns = PoseSignal.turningPoints(signal, delta);
        if (doneAtMs != null) {
          for (final reps in _windows(signal, turns, delta, expectedReps)) {
            if (reps.length < minReps) continue;
            final cost = _costBeforeDone(
              reps,
              vertical: vertical,
              torso: torso,
              hipX: hipX,
              doneAtMs: doneAtMs,
              expected: expectedReps,
            );
            if (cost < bestCost) {
              bestCost = cost;
              best = _Candidate(
                '$name.${vertical ? 'y' : 'x'}',
                reps,
                vertical,
              );
            }
          }
          continue;
        }
        for (final reps in _regularChains(signal, turns, delta)) {
          // Too short to be a set: it must not hide one that is long enough.
          if (reps.length < minReps) continue;
          final candidate = _Candidate(
            '$name.${vertical ? 'y' : 'x'}',
            reps,
            vertical,
          );
          if (best == null || candidate.beats(best, expectedReps)) {
            best = candidate;
          }
        }
      }
    }
    if (best == null) return null;

    final end = best.reps.last.endIndex * gridMs + _padMs;
    return SetRange(
      startMs: math.max(0, best.reps.first.startIndex * gridMs - _padMs),
      endMs: durationMs != null && durationMs > 0
          ? math.min(durationMs, end)
          : end,
      reps: best.reps.length,
      trackedSignal: best.signal,
    );
  }

  /// Every run of consecutive reps that could be the set. A set often touches
  /// other movement (unracking, plates), so parts of a run count too, and reps
  /// are read from the top as well as from the bottom.
  static Iterable<List<_Rep>> _windows(
    List<double> s,
    List<int> turns,
    double delta,
    int? expected,
  ) sync* {
    for (final parity in [0, 1]) {
      final runs = <List<_Rep>>[];
      for (var i = parity; i + 2 < turns.length; i += 2) {
        final start = _departure(s, turns[i], turns[i + 1], 0.1 * delta);
        final ms = (turns[i + 2] - start) * gridMs;
        if (ms < _minRepMs || ms > _maxRepMs) continue;
        final rep = _Rep(
          start,
          turns[i + 2],
          (s[turns[i + 1]] - s[turns[i]]).abs(),
        );
        if (runs.isEmpty ||
            (start - runs.last.last.endIndex) * gridMs > _maxGapMs) {
          runs.add([]);
        }
        runs.last.add(rep);
      }
      for (final run in runs) {
        if (expected == null) {
          yield run;
          continue;
        }
        for (var from = 0; from < run.length; from++) {
          final last = math.min(run.length, from + expected + 1);
          for (var to = from + 1; to <= last; to++) {
            yield run.sublist(from, to);
          }
        }
      }
    }
  }

  /// How unlike the set these reps are, lower = better. "Done" is usually tapped
  /// as soon as the set is over, sometimes later: 20 s of distance weigh like
  /// missing a quarter of the reps. The weights sit on a plateau of `gym_station/ml/eval_range.py`.
  static double _costBeforeDone(
    List<_Rep> reps, {
    required bool vertical,
    required double torso,
    required List<double?> hipX,
    required int doneAtMs,
    required int? expected,
  }) {
    double spread(Iterable<double> values) {
      final v = values.toList();
      final mid = _median(v);
      return v.fold(0.0, (sum, x) => sum + (x - mid).abs()) / v.length / mid;
    }

    final count = expected == null
        ? 1 / reps.length
        : (reps.length - expected).abs() / expected;
    final late = math.max(0, doneAtMs - reps.last.endIndex * gridMs) / 60000;
    final swing = _median([for (final r in reps) r.amplitude]) / torso;
    // Somebody walking swings too, but does not stay in place.
    final hips = hipX
        .sublist(reps.first.startIndex, reps.last.endIndex + 1)
        .nonNulls;
    final travel = hips.isEmpty
        ? 0.0
        : (hips.reduce(math.max) - hips.reduce(math.min)) / torso;
    return 4 * count +
        3 * late +
        spread(reps.map((r) => r.amplitude)) +
        spread(reps.map((r) => (r.endIndex - r.startIndex).toDouble())) +
        (vertical ? 0 : 1.2) +
        math.max(0, travel - 0.5) -
        0.7 * math.min(swing, 2);
  }

  /// One rep = turning points i → i+2. Keeps reps of plausible duration whose
  /// amplitude and period look like the typical one, grouped into chains without
  /// a pause over [_maxGapMs].
  static List<List<_Rep>> _regularChains(
    List<double> s,
    List<int> turns,
    double delta,
  ) {
    final reps = <_Rep>[];
    for (var i = 0; i + 2 < turns.length; i += 2) {
      final start = _departure(s, turns[i], turns[i + 1], 0.1 * delta);
      final ms = (turns[i + 2] - start) * gridMs;
      if (ms < _minRepMs || ms > _maxRepMs) continue;
      reps.add(
        _Rep(start, turns[i + 2], (s[turns[i + 1]] - s[turns[i]]).abs()),
      );
    }
    if (reps.isEmpty) return const [];
    final amp = _median([for (final r in reps) r.amplitude]);
    final period = _median([
      for (final r in reps) (r.endIndex - r.startIndex).toDouble(),
    ]);

    final chains = <List<_Rep>>[];
    for (final r in reps) {
      final len = (r.endIndex - r.startIndex).toDouble();
      if (r.amplitude < 0.5 * amp || len < 0.5 * period || len > 2 * period) {
        continue;
      }
      if (chains.isEmpty ||
          (r.startIndex - chains.last.last.endIndex) * gridMs > _maxGapMs) {
        chains.add([]);
      }
      chains.last.add(r);
    }
    return chains;
  }

  /// The zigzag anchors an extremum at its *first* sample, so after a still
  /// pause the rep would start where the pause began. Moves [from] to the last
  /// sample (before [until]) still within [tolerance] of it.
  static int _departure(List<double> s, int from, int until, double tolerance) {
    var i = from;
    while (i + 1 < until && (s[i + 1] - s[from]).abs() <= tolerance) {
      i++;
    }
    return i;
  }

  /// Visibility-weighted midpoint of a left/right pair per 500 ms bucket (the
  /// mean of the samples falling in it), in height units (x × aspect).
  static List<math.Point<double>?> _gridMidpoints(
    List<PoseFrame> frames,
    int buckets,
    int left,
    int right,
    double aspect,
  ) {
    final sx = List<double>.filled(buckets, 0);
    final sy = List<double>.filled(buckets, 0);
    final n = List<int>.filled(buckets, 0);
    for (final f in frames) {
      final m = _mid(f, left, right, aspect);
      if (m == null) continue;
      final b = f.tMs ~/ gridMs;
      sx[b] += m.x;
      sy[b] += m.y;
      n[b]++;
    }
    return [
      for (var b = 0; b < buckets; b++)
        n[b] == 0 ? null : math.Point(sx[b] / n[b], sy[b] / n[b]),
    ];
  }

  static math.Point<double>? _mid(PoseFrame f, int l, int r, double aspect) {
    final a = f.point(l), b = f.point(r);
    final wa = a.visibility, wb = b.visibility;
    if (math.max(wa, wb) < _minVisibility || wa + wb <= 0) return null;
    return math.Point(
      (a.x * wa + b.x * wb) / (wa + wb) * aspect,
      (a.y * wa + b.y * wb) / (wa + wb),
    );
  }

  static double? _medianTorso(List<PoseFrame> frames, double aspect) {
    final lengths = <double>[];
    for (final f in frames) {
      final s = _mid(
        f,
        PoseLandmarkIndex.leftShoulder,
        PoseLandmarkIndex.rightShoulder,
        aspect,
      );
      final h = _mid(
        f,
        PoseLandmarkIndex.leftHip,
        PoseLandmarkIndex.rightHip,
        aspect,
      );
      if (s == null || h == null) continue;
      final d = s.distanceTo(h);
      if (d > 0.01) lengths.add(d);
    }
    return lengths.isEmpty ? null : _median(lengths);
  }

  static double _median(List<double> v) {
    final s = [...v]..sort();
    return s[s.length ~/ 2];
  }
}

class _Rep {
  const _Rep(this.startIndex, this.endIndex, this.amplitude);
  final int startIndex;
  final int endIndex;
  final double amplitude;
}

class _Candidate {
  const _Candidate(this.signal, this.reps, this.vertical);
  final String signal;
  final List<_Rep> reps;
  final bool vertical;

  double get _score =>
      reps.length * (vertical ? 1.0 : SetRangeDetector._horizontalWeight);
  double get _amplitude =>
      reps.fold(0.0, (sum, r) => sum + r.amplitude) / reps.length;

  /// Without an expected count the longest chain wins. With one: the closest
  /// count, then a vertical movement (walking is sideways), then the biggest.
  bool beats(_Candidate other, int? expected) {
    if (expected == null) return _score > other._score;
    final miss = (reps.length - expected).abs();
    final otherMiss = (other.reps.length - expected).abs();
    if (miss != otherMiss) return miss < otherMiss;
    if (vertical != other.vertical) return vertical;
    return _amplitude > other._amplitude;
  }
}
