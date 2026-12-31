import 'dart:math' as math;

import '../pose/pose_analysis.dart';
import '../pose/pose_metrics.dart';
import '../pose/pose_signal.dart';
import 'lift_family.dart';
import 'lift_phase.dart';

/// Turns keypoints into lift phases. An interface on purpose: the rules below
/// are v1; a learned model (trained on the human corrections) replaces them
/// behind the same contract — frames in, [LiftPhases] with its detector name out.
abstract class LiftPhaseDetector {
  /// Null when the frames can't tell (too few, nobody seen). [aspectRatio] =
  /// picture width / height (null = unknown), see [PoseFrame.isotropic].
  LiftPhases? detect(
    LiftFamily lift,
    List<PoseFrame> frames, {
    double? aspectRatio,
  });
}

/// The phases of [frames] when [exerciseName] is a core lift, else null.
LiftPhases? detectLiftPhases(
  String? exerciseName,
  List<PoseFrame> frames, {
  required double? aspectRatio,
  LiftPhaseDetector detector = const RulesLiftPhaseDetector(),
}) {
  final lift = liftFamilyOf(exerciseName);
  return lift == null
      ? null
      : detector.detect(lift, frames, aspectRatio: aspectRatio);
}

/// Hand-written rules on the keypoints (2D, one camera). Every rule and
/// threshold is explained in `etm/documentation/lift-technique.md` ("Phase
/// detection"). Image y grows downwards: "bar <= knee" means the bar is above it.
class RulesLiftPhaseDetector implements LiftPhaseDetector {
  const RulesLiftPhaseDetector();

  static const name = 'rules-v1';

  @override
  LiftPhases? detect(
    LiftFamily lift,
    List<PoseFrame> frames, {
    double? aspectRatio,
  }) {
    final s = _Signals.of([for (final f in frames) f.isotropic(aspectRatio)]);
    if (s == null) return null;
    final reps = switch (lift) {
      LiftFamily.snatch => _pulls(s, 'snatch'),
      LiftFamily.clean => _pulls(s, 'clean'),
      LiftFamily.cleanAndJerk => _pulls(s, 'clean', thenJerk: true),
      LiftFamily.jerk => _jerks(s),
      LiftFamily.squat => _cycles(s, s.hip, 'squat', _squatNames),
      LiftFamily.bench => _cycles(s, s.bar, 'bench', _benchNames),
      LiftFamily.deadlift => _deadlifts(s),
    };
    return LiftPhases(detector: name, lift: lift, reps: reps);
  }

  static const _squatNames = ['descent', 'bottom', 'ascent', 'lockout'];
  static const _benchNames = ['descent', 'touch', 'press', 'lockout'];

  // ── snatch / clean (+ jerk) ──────────────────────────────────────────────

  /// Bar travel that makes a pull, in torso lengths (floor → overhead ≈ 2.5).
  static const _pullSwing = 0.6;

  /// Longest second pull search after mid-thigh, and longest drop under the bar.
  static const _extensionWindowMs = 800;
  static const _catchWindowMs = 1200;

  List<List<LiftPhase>> _pulls(
    _Signals s,
    String lift, {
    bool thenJerk = false,
  }) {
    final reps = <List<LiftPhase>>[];
    var prevEnd = 0;
    for (final (lo, hi, end) in s.risingSwings(s.bar, _pullSwing * s.torso)) {
      // A pull starts with the bar at or below the hips; a rise from the
      // shoulders is a jerk (or the recovery of a front squat).
      if (s.bar[lo] < s.hip[lo] - 0.1 * s.torso || lo < prevEnd) continue;
      final out = _Phases(s);
      final liftoff = s.leaves(lo, hi);
      final setup = s.plateauStart(lo, prevEnd);
      out.add('$lift.setup', setup, liftoff);

      final hang = s.bar[liftoff] <= s.knee[liftoff];
      final kneeIdx = hang
          ? liftoff
          : s.firstWhere(liftoff, hi, (i) => s.bar[i] <= s.knee[i]) ?? liftoff;
      final midIdx =
          s.firstWhere(
            kneeIdx,
            hi,
            (i) => s.bar[i] <= (s.knee[i] + s.hip[i]) / 2,
          ) ??
          kneeIdx;
      // Full extension: knees + hips most open (triple extension, the ankles
      // can't be told apart from MoveNet's points); else the hips highest.
      final extEnd = math.min(s.until(midIdx, _extensionWindowMs), end);
      final ext =
          s.argMax(midIdx, extEnd, (i) => s.kneeAngle[i] + s.hipAngle[i]) ??
          s.argMax(midIdx, extEnd, (i) => -s.hip[i])!;
      // Turnover ends when the bar stops rising (received); the catch runs to
      // the bottom of the receiving position and until the hips come back up.
      final received = s.barReceived(ext, end);
      final bottom =
          s.argMax(
            received,
            math.min(s.until(received, _catchWindowMs), end),
            (i) => s.hip[i],
          ) ??
          received;
      final catchEnd = s.hipRecovered(bottom, ext, end);
      final stood = s.stoodUp(catchEnd, ext, end);

      if (!hang) out.add('$lift.first_pull', liftoff, kneeIdx);
      out
        ..add('$lift.transition', kneeIdx, midIdx)
        ..add('$lift.second_pull', midIdx, ext)
        ..add('$lift.turnover', ext, received)
        ..add('$lift.catch', received, catchEnd)
        ..add('$lift.recovery', catchEnd, stood);
      prevEnd = stood;
      if (thenJerk) {
        final jerk = _jerkIn(s, stood, end);
        out.phases.addAll(jerk);
        if (jerk.isNotEmpty) prevEnd = s.indexOf(jerk.last.endMs);
      }
      if (out.phases.isNotEmpty) reps.add(out.phases);
    }
    return reps;
  }

  List<List<LiftPhase>> _jerks(_Signals s) {
    final reps = <List<LiftPhase>>[];
    var prevEnd = 0;
    for (final (lo, _, end) in s.risingSwings(s.bar, _pullSwing * s.torso)) {
      if (lo < prevEnd) continue;
      final jerk = _jerkIn(s, math.max(prevEnd, s.until(lo, -1500)), end);
      if (jerk.isEmpty) continue;
      reps.add(jerk);
      prevEnd = s.indexOf(jerk.last.endMs);
    }
    return reps;
  }

  /// The jerk between [from] (standing, bar racked) and [to].
  List<LiftPhase> _jerkIn(_Signals s, int from, int to) {
    if (to - from < 4) return const [];
    final top = s.argMax(from, to, (i) => -s.bar[i])!;
    // Never overhead: no jerk in this window.
    if (s.bar[top] > s.shoulder[top] - 0.3 * s.torso) return const [];
    final rackLevel = s.bar[from];
    final rise =
        s.lastWhere(from, top, (i) => s.bar[i] >= rackLevel - 0.1 * s.torso) ??
        from;
    // The dip is the hips' low point just before the bar leaves the shoulders
    // (a dip lasts ~0.2-0.4 s); [from] may still be the clean's recovery.
    final dipFrom = math.max(from, s.until(rise, -800));
    final dipBottom = s.argMax(dipFrom, rise + 1, (i) => s.hip[i])!;
    final stand = s.hip.sublist(dipFrom, dipBottom + 1).reduce(math.min);
    // It starts where the hips had gone 20 % of its depth (robust to the sway
    // of a lifter standing with the bar racked).
    final depth = s.hip[dipBottom] - stand;
    final dipStart =
        s.lastWhere(
          dipFrom,
          dipBottom,
          (i) => s.hip[i] <= stand + 0.2 * depth,
        ) ??
        dipFrom;
    final ext = s.argMax(
      dipBottom,
      math.min(s.until(dipBottom, 700), to),
      (i) => -s.hip[i],
    )!;
    final received = s.barReceived(ext, to);
    final bottom =
        s.argMax(
          received,
          math.min(s.until(received, 800), to),
          (i) => s.hip[i],
        ) ??
        received;
    final catchEnd = s.hipRecovered(bottom, ext, to);
    final stood = s.stoodUp(catchEnd, ext, to, feetTogether: true);
    return (_Phases(s)
          ..add('jerk.dip', dipStart, dipBottom)
          ..add('jerk.drive', dipBottom, ext)
          ..add('jerk.drop_under', ext, received)
          ..add('jerk.catch', received, catchEnd)
          ..add('jerk.recovery', catchEnd, stood))
        .phases;
  }

  // ── squat / bench ────────────────────────────────────────────────────────

  /// Share of the rep's range counted as "at the bottom" / "locked out".
  static const _endZone = 0.07;

  /// top → bottom → top on [y] (hips for the squat, bar for the bench).
  List<List<LiftPhase>> _cycles(
    _Signals s,
    List<double> y,
    String lift,
    List<String> names,
  ) {
    final range = y.reduce(math.max) - y.reduce(math.min);
    final delta = math.max(0.15 * s.torso, 0.3 * range);
    final turns = PoseSignal.turningPoints(y, delta);
    final reps = <List<LiftPhase>>[];
    for (var k = 0; k + 2 < turns.length; k++) {
      final a = turns[k], b = turns[k + 1], c = turns[k + 2];
      if (y[b] <= y[a]) continue; // b must be a bottom
      final rom = y[b] - math.min(y[a], y[c]);
      final zone = _endZone * rom;
      // The rep starts when the point leaves the top, not when the clip does.
      final start = s.lastWhere(a, b, (i) => y[i] <= y[a] + zone) ?? a;
      final bottomStart = s.firstWhere(a, b, (i) => y[i] >= y[b] - zone) ?? b;
      final bottomEnd = s.lastWhere(b, c, (i) => y[i] >= y[b] - zone) ?? b;
      final lockStart =
          s.firstWhere(bottomEnd, c, (i) => y[i] <= y[c] + zone) ?? c;
      final out = _Phases(s)
        ..add('$lift.${names[0]}', start, bottomStart)
        ..add('$lift.${names[1]}', bottomStart, bottomEnd)
        ..add('$lift.${names[2]}', bottomEnd, lockStart)
        ..add('$lift.${names[3]}', lockStart, c);
      if (out.phases.isNotEmpty) reps.add(out.phases);
      k++; // the next rep starts at c
    }
    return reps;
  }

  // ── deadlift ─────────────────────────────────────────────────────────────

  List<List<LiftPhase>> _deadlifts(_Signals s) {
    final reps = <List<LiftPhase>>[];
    var prevEnd = 0;
    for (final (lo, hi, end) in s.risingSwings(s.bar, 0.4 * s.torso)) {
      if (lo < prevEnd) continue;
      final rom = s.bar[lo] - s.bar[hi];
      final zone = _endZone * rom;
      final liftoff = s.leaves(lo, hi);
      final kneeIdx =
          s.firstWhere(liftoff, hi, (i) => s.bar[i] <= s.knee[i]) ?? liftoff;
      final lockStart =
          s.firstWhere(kneeIdx, hi, (i) => s.bar[i] <= s.bar[hi] + zone) ?? hi;
      final lockEnd =
          s.lastWhere(hi, end, (i) => s.bar[i] <= s.bar[hi] + zone) ?? hi;
      final out = _Phases(s)
        ..add('deadlift.setup', s.plateauStart(lo, prevEnd), liftoff)
        ..add('deadlift.floor_to_knee', liftoff, kneeIdx)
        ..add('deadlift.knee_to_lockout', kneeIdx, lockStart)
        ..add('deadlift.lockout', lockStart, lockEnd)
        ..add('deadlift.lowering', lockEnd, end);
      prevEnd = end;
      if (out.phases.isNotEmpty) reps.add(out.phases);
    }
    return reps;
  }
}

/// Collects phases by frame index; drops empty ones.
class _Phases {
  _Phases(this.s);
  final _Signals s;
  final phases = <LiftPhase>[];

  void add(String key, int a, int b) {
    if (b <= a || s.t[b] <= s.t[a]) return;
    phases.add(
      LiftPhase(
        key: key,
        startMs: s.t[a],
        endMs: s.t[b],
        confidence: s.confidence(a, b),
      ),
    );
  }
}

/// The per-frame series the rules read, spikes removed and gaps filled.
class _Signals {
  _Signals._(this.frames, this.torso, String side) {
    t = [for (final f in frames) f.tMs];
    final rawBar = [
      for (final f in frames)
        _midY(f, PoseLandmarkIndex.leftWrist, PoseLandmarkIndex.rightWrist),
    ];
    final rawHip = [
      for (final f in frames)
        _midY(f, PoseLandmarkIndex.leftHip, PoseLandmarkIndex.rightHip),
    ];
    seen = [
      for (var i = 0; i < frames.length; i++)
        !rawBar[i].isNaN || !rawHip[i].isNaN,
    ];
    bar = _clean(rawBar);
    hip = _clean(rawHip);
    knee = _clean([
      for (final f in frames)
        _midY(f, PoseLandmarkIndex.leftKnee, PoseLandmarkIndex.rightKnee),
    ]);
    shoulder = _clean([
      for (final f in frames)
        _midY(
          f,
          PoseLandmarkIndex.leftShoulder,
          PoseLandmarkIndex.rightShoulder,
        ),
    ]);
    final angles = [for (final f in frames) PoseMetrics.anglesAt(f, side)];
    kneeAngle = [for (final a in angles) a.knee ?? double.nan];
    hipAngle = [for (final a in angles) a.hip ?? double.nan];
    ankleGap = _clean([
      for (final f in frames)
        () {
          final l = f.point(PoseLandmarkIndex.leftAnkle);
          final r = f.point(PoseLandmarkIndex.rightAnkle);
          return l.visibility >= _minSeen && r.visibility >= _minSeen
              ? (l.x - r.x).abs()
              : double.nan;
        }(),
    ]);
  }

  static const _minSeen = 0.3;

  static _Signals? of(List<PoseFrame> frames) {
    if (frames.length < 8) return null;
    final sorted = [...frames]..sort((a, b) => a.tMs.compareTo(b.tMs));
    final torso = PoseMetrics.medianTorsoLength(sorted);
    if (torso == null) return null;
    final s = _Signals._(sorted, torso, PoseMetrics.visibleSide(sorted));
    return s.seen.where((v) => v).length < 8 ? null : s;
  }

  final List<PoseFrame> frames;
  final double torso;
  late final List<int> t;
  late final List<bool> seen;
  late final List<double> bar, hip, knee, shoulder, ankleGap;
  late final List<double> kneeAngle, hipAngle;

  int get last => frames.length - 1;

  static double _midY(PoseFrame f, int l, int r) {
    final a = f.point(l), b = f.point(r);
    final sa = a.visibility >= _minSeen, sb = b.visibility >= _minSeen;
    if (sa && sb) return (a.y + b.y) / 2;
    if (sa) return a.y;
    if (sb) return b.y;
    return double.nan;
  }

  /// Median of 5 (a keypoint swapping joints for one frame is common: the
  /// wrists overhead jump by a torso length), then the 3-point smoothing.
  static List<double> _clean(List<double> raw) {
    final med = List<double>.filled(raw.length, double.nan);
    for (var i = 0; i < raw.length; i++) {
      final w = [
        for (
          var j = math.max(0, i - 2);
          j <= math.min(raw.length - 1, i + 2);
          j++
        )
          if (!raw[j].isNaN) raw[j],
      ]..sort();
      if (w.isNotEmpty) med[i] = w[w.length ~/ 2];
    }
    final out = PoseSignal.smooth(med);
    return out.any((v) => v.isNaN) ? List.filled(raw.length, 0) : out;
  }

  /// Last index whose time is at most [ms] after (before, if negative) [i]'s.
  int until(int i, int ms) {
    final target = t[i] + ms;
    if (ms >= 0) {
      var j = i;
      while (j < last && t[j + 1] <= target) {
        j++;
      }
      return j;
    }
    var j = i;
    while (j > 0 && t[j - 1] >= target) {
      j--;
    }
    return j;
  }

  int indexOf(int tMs) {
    final i = t.indexWhere((v) => v >= tMs);
    return i < 0 ? last : i;
  }

  int? firstWhere(int from, int to, bool Function(int) test) {
    for (var i = from; i <= math.min(to, last); i++) {
      if (test(i)) return i;
    }
    return null;
  }

  int? lastWhere(int from, int to, bool Function(int) test) {
    for (var i = math.min(to, last); i >= from; i--) {
      if (test(i)) return i;
    }
    return null;
  }

  /// Index in [from, to) maximizing [value], NaN skipped.
  int? argMax(int from, int to, double Function(int) value) {
    int? best;
    for (var i = from; i < math.min(to, last + 1); i++) {
      final v = value(i);
      if (v.isNaN) continue;
      if (best == null || v > value(best)) best = i;
    }
    return best;
  }

  /// (low, high, next low) of each rise of the height (-y) by at least [delta].
  Iterable<(int, int, int)> risingSwings(List<double> y, double delta) sync* {
    final h = [for (final v in y) -v];
    final turns = PoseSignal.turningPoints(h, delta);
    for (var k = 0; k + 1 < turns.length; k++) {
      final lo = turns[k], hi = turns[k + 1];
      if (h[hi] <= h[lo]) continue;
      yield (lo, hi, k + 2 < turns.length ? turns[k + 2] : last);
    }
  }

  /// The frame the bar leaves its low point [lo]: walking back from where it
  /// passes the knee (mid-thigh for a hang start), the last frame it wasn't
  /// rising (< 0.15 torso/s). Robust to a long, noisy setup.
  int leaves(int lo, int hi) {
    final hang = bar[lo] <= knee[lo];
    final anchor =
        firstWhere(
          lo,
          hi,
          (i) => hang ? bar[i] <= (knee[i] + hip[i]) / 2 : bar[i] <= knee[i],
        ) ??
        hi;
    var i = anchor;
    while (i > lo && riseSpeed(i) > 0.15 * torso / 1000) {
      i--;
    }
    return i;
  }

  /// How fast the bar rises into frame [i], in image heights per ms.
  double riseSpeed(int i) =>
      i == 0 ? 0 : (bar[i - 1] - bar[i]) / math.max(1, t[i] - t[i - 1]);

  /// The bar is received after the extension [ext]: its rise speed falls
  /// under 20 % of its peak (it keeps rising slowly as the lifter stands up,
  /// so "highest point" would be the end of the recovery).
  int barReceived(int ext, int end) {
    final stop = math.min(until(ext, 1500), end);
    final peak = argMax(ext + 1, stop + 1, riseSpeed);
    if (peak == null || riseSpeed(peak) <= 0) return ext;
    final slow = firstWhere(
      peak + 1,
      stop,
      (i) => riseSpeed(i) < 0.2 * riseSpeed(peak),
    );
    return slow == null ? stop : slow - 1;
  }

  /// How long the bar rested at [lo] before (setup), at most 3 s, never before [floor].
  int plateauStart(int lo, int floor) {
    var i = lo;
    while (i > floor &&
        t[lo] - t[i - 1] <= 3000 &&
        (bar[i - 1] - bar[lo]).abs() < 0.1 * torso) {
      i--;
    }
    return i;
  }

  /// End of the catch: the hips have come back up 30 % of the drop under the
  /// bar (at least 5 % of a torso).
  int hipRecovered(int catchStart, int ext, int end) {
    final drop = hip[catchStart] - hip[ext];
    final rise = math.max(0.05 * torso, 0.3 * drop);
    return firstWhere(
          catchStart + 1,
          end,
          (i) => hip[i] < hip[catchStart] - rise,
        ) ??
        math.min(catchStart + 1, end);
  }

  /// Standing again: hips back near their extension height (and, for a split
  /// jerk, the feet back together).
  int stoodUp(int from, int ext, int end, {bool feetTogether = false}) {
    final gap0 = ankleGap[ext];
    return firstWhere(
          from,
          end,
          (i) =>
              hip[i] <= hip[ext] + 0.1 * torso &&
              (!feetTogether || ankleGap[i] <= gap0 * 1.3 + 0.02),
        ) ??
        end;
  }

  /// Samples in the phase (3+ = full trust) × share of them with wrists or hips seen.
  double confidence(int a, int b) {
    final samples = math.min(1.0, (b - a) / 3);
    final seenShare =
        [for (var i = a; i <= b; i++) seen[i]].where((v) => v).length /
        (b - a + 1);
    return ((samples * seenShare) * 100).roundToDouble() / 100;
  }
}
