import 'dart:math' as math;

import 'pose_analysis.dart';
import 'pose_signal.dart';

/// Turns raw skeleton frames into the [PoseSummary]: reps, tempo, joint angles
/// and bar path. Pure Dart — no model, no video — so it is unit-tested on
/// synthetic landmark series.
///
/// Everything works in the normalized image space of the frames, y growing
/// downwards. Distances are expressed in torso lengths (shoulder midpoint →
/// hip midpoint) so a result doesn't depend on how far the camera stood.
abstract final class PoseMetrics {
  /// Landmarks below this likelihood are treated as "not seen".
  static const minVisibility = 0.5;

  /// Rep counting tolerates much weaker landmarks: at the bottom of a press
  /// the wrists sit on the chest and the detector's confidence drops below
  /// [minVisibility] for the whole pause of a tempo rep. Read as "not seen",
  /// those frames were filled with the top position and the rep vanished.
  /// The position is still right at low confidence, so the rep signal keeps it.
  static const _signalMinVisibility = 0.15;

  /// A turning point needs the signal to move at least this fraction of its
  /// total range, and never less than [_minSwing] (jitter floor, in torso
  /// lengths).
  static const _swingFraction = 0.30;
  static const _minSwing = 0.15;

  /// At most this many stills go to the LLM (image tokens are the cost).
  static const maxKeyFrames = 4;

  /// [aspectRatio] = picture width / height, see [PoseFrame.isotropic].
  static PoseSummary summarize(
    List<PoseFrame> raw, {
    required int durationMs,
    double? aspectRatio,
  }) {
    final frames = [for (final f in raw) f.isotropic(aspectRatio)];
    if (frames.length < 3) {
      return PoseSummary(
        durationMs: durationMs,
        detectedFrames: frames.length,
        aspectRatio: aspectRatio,
      );
    }

    final torso = medianTorsoLength(frames);
    final side = visibleSide(frames);
    final tracked = _dominantPoint(frames);
    final (track: wrists, :measured) = _repairWrists(frames, torso);
    final signal = PoseSignal.smooth([
      for (var i = 0; i < frames.length; i++)
        (tracked == _Tracked.wrist
                ? wrists[i]?.y
                : _midY(frames[i], tracked, _signalMinVisibility)) ??
            double.nan,
    ]);

    final reps = torso == null
        ? const <PoseRep>[]
        : _segmentReps(
            frames,
            signal,
            torso: torso,
            side: side,
            frontal: _cameraView(frames, torso) == 'front',
          );
    final bar = torso == null ? null : _barPath(frames, wrists, reps, torso);
    final view = torso == null ? null : _cameraView(frames, torso);
    final fidelity = torso == null
        ? null
        : _fidelity(frames, measured, reps, torso);

    return PoseSummary(
      reps: reps,
      trackedPoint: tracked == _Tracked.wrist ? 'wrist' : 'hip',
      side: side,
      barLateralDriftTorso: PoseSummary.isPoorTracking(fidelity)
          ? null
          : bar?.lateral,
      barVerticalTravelTorso: PoseSummary.isPoorTracking(fidelity)
          ? null
          : bar?.vertical,
      barPathFidelity: fidelity,
      cameraView: view,
      keyFrames: selectKeyFrames(reps, durationMs: durationMs),
      durationMs: durationMs,
      detectedFrames: frames.length,
      aspectRatio: aspectRatio,
    );
  }

  /// Picks up to [maxKeyFrames] moments where a fault is most likely, from the
  /// keypoints: the bottom of the shallowest rep, the sticking point of the
  /// slowest rep (else the bottom of the last), the bottom with the most forward
  /// lean and the top of the last rep, then rep 1 to fill. Chronological, no
  /// two within [_keyFrameGapMs]. One rep: lowest, halfway, highest; no rep:
  /// three points along the clip. The review also gets the whole video on
  /// Gemini; these stills are its annotated close-ups.
  static List<PoseKeyFrame> selectKeyFrames(
    List<PoseRep> reps, {
    required int durationMs,
  }) {
    if (reps.isEmpty) {
      if (durationMs <= 0) return const [];
      return [
        for (final pct in const [25, 50, 75])
          PoseKeyFrame(
            tMs: durationMs * pct ~/ 100,
            label: 'moment at $pct% of the set',
          ),
      ];
    }
    if (reps.length == 1) {
      final r = reps.first;
      return [
        PoseKeyFrame(tMs: r.lowestMs, label: 'lowest point of the rep'),
        PoseKeyFrame(
          tMs: (r.lowestMs + r.highestMs) ~/ 2,
          label: 'halfway between lowest and highest point',
        ),
        PoseKeyFrame(tMs: r.highestMs, label: 'highest point of the rep'),
      ];
    }
    final picked = <PoseKeyFrame>[];
    void add(int tMs, String label) {
      if (picked.length >= maxKeyFrames) return;
      if (picked.any((k) => (k.tMs - tMs).abs() < _keyFrameGapMs)) return;
      picked.add(PoseKeyFrame(tMs: tMs, label: label));
    }

    String n(PoseRep r) => '${reps.indexOf(r) + 1}';
    PoseRep? pick(double? Function(PoseRep) of, {required bool lowest}) {
      PoseRep? best;
      double? bestValue;
      for (final r in reps) {
        final v = of(r);
        if (v == null) continue;
        if (bestValue == null || (lowest ? v < bestValue : v > bestValue)) {
          best = r;
          bestValue = v;
        }
      }
      return best;
    }

    final shallowest = pick((r) => r.rangeOfMotionTorso, lowest: true);
    if (shallowest != null) {
      add(
        shallowest.lowestMs,
        'lowest point of rep ${n(shallowest)} (shortest range of motion)',
      );
    }
    final slowest = pick(
      (r) => r.stickingPointMs == null ? null : r.concentricMeanSpeed,
      lowest: true,
    );
    final last = reps.last;
    if (slowest != null) {
      add(
        slowest.stickingPointMs!,
        'sticking point of rep ${n(slowest)} (slowest rep)',
      );
    } else {
      add(last.lowestMs, 'lowest point of rep ${reps.length} (last)');
    }
    final leaning = pick((r) => r.anglesAtLowest?.torsoLean, lowest: false);
    if (leaning != null) {
      add(
        leaning.lowestMs,
        'lowest point of rep ${n(leaning)} (most forward lean)',
      );
    }
    add(last.highestMs, 'highest point of rep ${reps.length} (last)');
    final first = reps.first;
    add(first.lowestMs, 'lowest point of rep 1');
    add(first.highestMs, 'highest point of rep 1');
    add(last.lowestMs, 'lowest point of rep ${reps.length} (last)');
    picked.sort((a, b) => a.tMs.compareTo(b.tMs));
    return picked;
  }

  /// Two stills closer than this show the same moment.
  static const _keyFrameGapMs = 300;

  /// Interior angle at [b] formed by [a]-[b]-[c], in degrees (0..180). Points
  /// of a [PoseFrame.isotropic] frame, else the angle is skewed.
  static double angleDegrees(PosePoint a, PosePoint b, PosePoint c) {
    final v1x = a.x - b.x, v1y = a.y - b.y;
    final v2x = c.x - b.x, v2y = c.y - b.y;
    final norm =
        math.sqrt(v1x * v1x + v1y * v1y) * math.sqrt(v2x * v2x + v2y * v2y);
    if (norm == 0) return 0;
    final cos = ((v1x * v2x + v1y * v2y) / norm).clamp(-1.0, 1.0);
    return math.acos(cos) * 180 / math.pi;
  }

  /// Angles of the [side] of the body in [frame]; a value is null when any of
  /// its joints is below [minVisibility]. [frame] must be
  /// [PoseFrame.isotropic].
  static PoseAngles anglesAt(PoseFrame frame, String? side) {
    final left = side != 'right';
    PosePoint p(int l, int r) => frame.point(left ? l : r);
    final shoulder = p(
      PoseLandmarkIndex.leftShoulder,
      PoseLandmarkIndex.rightShoulder,
    );
    final elbow = p(PoseLandmarkIndex.leftElbow, PoseLandmarkIndex.rightElbow);
    final wrist = p(PoseLandmarkIndex.leftWrist, PoseLandmarkIndex.rightWrist);
    final hip = p(PoseLandmarkIndex.leftHip, PoseLandmarkIndex.rightHip);
    final knee = p(PoseLandmarkIndex.leftKnee, PoseLandmarkIndex.rightKnee);
    final ankle = p(PoseLandmarkIndex.leftAnkle, PoseLandmarkIndex.rightAnkle);

    bool seen(List<PosePoint> pts) =>
        pts.every((q) => q.visibility >= minVisibility);
    double? round(double v) => (v * 10).roundToDouble() / 10;

    return PoseAngles(
      knee: seen([hip, knee, ankle])
          ? round(angleDegrees(hip, knee, ankle))
          : null,
      hip: seen([shoulder, hip, knee])
          ? round(angleDegrees(shoulder, hip, knee))
          : null,
      elbow: seen([shoulder, elbow, wrist])
          ? round(angleDegrees(shoulder, elbow, wrist))
          : null,
      torsoLean: seen([shoulder, hip])
          ? round(
              math.atan2(
                    (shoulder.x - hip.x).abs(),
                    (hip.y - shoulder.y).abs(),
                  ) *
                  180 /
                  math.pi,
            )
          : null,
    );
  }

  /// The skeleton at [tMs], interpolated between the two bracketing samples so
  /// playback looks smooth at ~10 samples/s. Null when [tMs] falls in a gap
  /// wider than [maxGapMs] (the pose was lost) or outside the sampled range.
  static List<PosePoint>? interpolate(
    List<PoseFrame> frames,
    int tMs, {
    required int maxGapMs,
  }) {
    if (frames.isEmpty) return null;
    // Last frame whose tMs <= tMs.
    var lo = 0, hi = frames.length - 1;
    if (tMs < frames.first.tMs) return null;
    while (lo < hi) {
      final mid = (lo + hi + 1) >> 1;
      if (frames[mid].tMs <= tMs) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    final a = frames[lo];
    List<PosePoint> pointsOf(PoseFrame f) => [
      for (var i = 0; i < PoseLandmarkIndex.count; i++) f.point(i),
    ];
    if (lo == frames.length - 1) {
      return tMs - a.tMs <= maxGapMs ? pointsOf(a) : null;
    }
    final b = frames[lo + 1];
    final gap = b.tMs - a.tMs;
    if (gap > maxGapMs) {
      // Hold the earlier pose briefly rather than flashing on/off.
      return tMs - a.tMs <= maxGapMs ~/ 2 ? pointsOf(a) : null;
    }
    final t = gap == 0 ? 0.0 : (tMs - a.tMs) / gap;
    return [
      for (var i = 0; i < PoseLandmarkIndex.count; i++)
        PosePoint.lerp(a.point(i), b.point(i), t),
    ];
  }

  /// The wrist midpoint over time — the bar path — for drawing a trail behind
  /// the bar.
  static List<({int tMs, double x, double y})> wristTrail(
    List<PoseFrame> frames,
  ) {
    final track = _repairWrists(frames, medianTorsoLength(frames)).track;
    return [
      for (var i = 0; i < frames.length; i++)
        if (track[i] case final m?) (tMs: frames[i].tMs, x: m.x, y: m.y),
    ];
  }

  /// A hand moving further than this (torso lengths) between two samples is the
  /// model losing it, not the bar.
  static const _maxWristJumpTorso = 0.8;

  /// A jump that holds this long is believed: the earlier position was wrong.
  static const _trustedRunMs = 2000;

  /// A sample further than this (torso lengths) from the middle of its two
  /// neighbours is flicker (the model switching hands), not speed.
  static const _flickerTorso = 0.25;

  /// Share of the samples (within the reps, when there are any) where the
  /// wrists were really seen and did not flicker: how far the bar path can be
  /// trusted.
  static double _fidelity(
    List<PoseFrame> frames,
    List<({double x, double y})?> measured,
    List<PoseRep> reps,
    double torso,
  ) {
    var total = 0, good = 0;
    for (var i = 0; i < frames.length; i++) {
      final t = frames[i].tMs;
      if (reps.isNotEmpty && (t < reps.first.startMs || t > reps.last.endMs)) {
        continue;
      }
      total++;
      final m = measured[i];
      if (m == null) continue;
      final a = i > 0 ? measured[i - 1] : null;
      final b = i + 1 < measured.length ? measured[i + 1] : null;
      if (a != null && b != null) {
        final dx = m.x - (a.x + b.x) / 2, dy = m.y - (a.y + b.y) / 2;
        final limit = torso * _flickerTorso;
        if (dx * dx + dy * dy > limit * limit) continue;
      }
      good++;
    }
    return total == 0 ? 0 : (good / total * 100).roundToDouble() / 100;
  }

  /// The wrist midpoint per frame, repaired where the model lost a keypoint:
  /// a hidden wrist is placed from the other one, abrupt jumps are dropped, and
  /// the holes are interpolated. Null before the first and after the last good
  /// sample. `measured` is the same before the jumps and holes were repaired,
  /// without the positions guessed from a single hand of a wide grip.
  static ({
    List<({double x, double y})?> track,
    List<({double x, double y})?> measured,
  })
  _repairWrists(List<PoseFrame> frames, double? torso) {
    PosePoint? seen(PoseFrame f, int i) =>
        f.point(i).visibility >= _signalMinVisibility ? f.point(i) : null;
    final left = [for (final f in frames) seen(f, PoseLandmarkIndex.leftWrist)];
    final right = [
      for (final f in frames) seen(f, PoseLandmarkIndex.rightWrist),
    ];

    // Both wrists put on one hand of a wide grip: neither is the middle.
    final widths = [
      for (var i = 0; i < frames.length; i++)
        if (left[i] != null && right[i] != null) _distance(left[i]!, right[i]!),
    ]..sort();
    final grip = widths.isEmpty ? 0.0 : widths[widths.length ~/ 2];
    if (torso != null && grip > torso * 0.5) {
      for (var i = 0; i < frames.length; i++) {
        if (left[i] != null &&
            right[i] != null &&
            _distance(left[i]!, right[i]!) < grip / 2) {
          left[i] = right[i] = null;
        }
      }
    }

    // Left-to-right hand offset, so one visible wrist still gives the middle.
    final offsets = _fillGaps(frames, [
      for (var i = 0; i < frames.length; i++)
        if (left[i] != null && right[i] != null)
          (x: right[i]!.x - left[i]!.x, y: right[i]!.y - left[i]!.y)
        else
          null,
    ], hold: true);

    final mid = List<({double x, double y})?>.generate(frames.length, (i) {
      final l = left[i], r = right[i];
      final o = offsets[i] ?? (x: 0.0, y: 0.0);
      if (l != null && r != null) {
        return (x: (l.x + r.x) / 2, y: (l.y + r.y) / 2);
      }
      if (l != null) return (x: l.x + o.x / 2, y: l.y + o.y / 2);
      if (r != null) return (x: r.x - o.x / 2, y: r.y - o.y / 2);
      return null;
    });
    final wide = torso != null && grip > torso * 0.5;
    final measured = [
      for (var i = 0; i < frames.length; i++)
        wide && (left[i] == null || right[i] == null) ? null : mid[i],
    ];
    if (torso != null) _dropJumps(frames, mid, torso * _maxWristJumpTorso);
    return (track: _fillGaps(frames, mid), measured: measured);
  }

  static double _distance(PosePoint a, PosePoint b) =>
      math.sqrt(math.pow(a.x - b.x, 2) + math.pow(a.y - b.y, 2));

  /// Cuts [track] into runs at every jump above [limit], then keeps the longest
  /// run and every run that continues from it or lasts [_trustedRunMs].
  static void _dropJumps(
    List<PoseFrame> frames,
    List<({double x, double y})?> track,
    double limit,
  ) {
    bool near(int i, int j) {
      final dx = track[i]!.x - track[j]!.x, dy = track[i]!.y - track[j]!.y;
      return dx * dx + dy * dy <= limit * limit;
    }

    final runs = <List<int>>[];
    for (var i = 0; i < track.length; i++) {
      if (track[i] == null) continue;
      if (runs.isEmpty || !near(runs.last.last, i)) runs.add([]);
      runs.last.add(i);
    }
    if (runs.length < 2) return;
    int span(List<int> r) => frames[r.last].tMs - frames[r.first].tMs;
    var main = 0;
    for (var i = 1; i < runs.length; i++) {
      if (span(runs[i]) > span(runs[main])) main = i;
    }
    final dropped = <int>[];
    var edge = runs[main].last;
    for (final run in runs.skip(main + 1)) {
      if (near(edge, run.first) || span(run) >= _trustedRunMs) {
        edge = run.last;
      } else {
        dropped.addAll(run);
      }
    }
    edge = runs[main].first;
    for (final run in runs.take(main).toList().reversed) {
      if (near(edge, run.last) || span(run) >= _trustedRunMs) {
        edge = run.first;
      } else {
        dropped.addAll(run);
      }
    }
    for (final i in dropped) {
      track[i] = null;
    }
  }

  /// Linear interpolation over the null samples; [hold] also extends the first
  /// and last values to the ends.
  static List<({double x, double y})?> _fillGaps(
    List<PoseFrame> frames,
    List<({double x, double y})?> track, {
    bool hold = false,
  }) {
    final out = [...track];
    var prev = -1;
    for (var i = 0; i < track.length; i++) {
      final b = track[i];
      if (b == null) continue;
      for (var j = prev + 1; j < i; j++) {
        if (prev < 0) {
          if (hold) out[j] = b;
          continue;
        }
        final a = track[prev]!;
        final t =
            (frames[j].tMs - frames[prev].tMs) /
            (frames[i].tMs - frames[prev].tMs);
        out[j] = (x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t);
      }
      prev = i;
    }
    if (hold && prev >= 0) {
      for (var j = prev + 1; j < track.length; j++) {
        out[j] = track[prev];
      }
    }
    return out;
  }

  // ── internals ────────────────────────────────────────────────────────────

  static PosePoint? _mid(
    PoseFrame f,
    int l,
    int r, [
    double minSeen = minVisibility,
  ]) {
    final a = f.point(l), b = f.point(r);
    final seenA = a.visibility >= minSeen;
    final seenB = b.visibility >= minSeen;
    if (seenA && seenB) {
      return PosePoint(
        (a.x + b.x) / 2,
        (a.y + b.y) / 2,
        math.min(a.visibility, b.visibility),
      );
    }
    if (seenA) return a;
    if (seenB) return b;
    return null;
  }

  static PosePoint? _midOf(
    PoseFrame f,
    _Tracked t, [
    double minSeen = minVisibility,
  ]) => t == _Tracked.wrist
      ? _mid(
          f,
          PoseLandmarkIndex.leftWrist,
          PoseLandmarkIndex.rightWrist,
          minSeen,
        )
      : _mid(f, PoseLandmarkIndex.leftHip, PoseLandmarkIndex.rightHip, minSeen);

  static double? _midY(
    PoseFrame f,
    _Tracked t, [
    double minSeen = minVisibility,
  ]) => _midOf(f, t, minSeen)?.y;

  static double? medianTorsoLength(List<PoseFrame> frames) {
    final lengths = <double>[];
    for (final f in frames) {
      final s = _mid(
        f,
        PoseLandmarkIndex.leftShoulder,
        PoseLandmarkIndex.rightShoulder,
      );
      final h = _mid(f, PoseLandmarkIndex.leftHip, PoseLandmarkIndex.rightHip);
      if (s == null || h == null) continue;
      final d = math.sqrt(math.pow(s.x - h.x, 2) + math.pow(s.y - h.y, 2));
      if (d > 0.01) lengths.add(d);
    }
    if (lengths.isEmpty) return null;
    lengths.sort();
    return lengths[lengths.length ~/ 2];
  }

  /// Side of the body the camera sees best: the one with the higher summed
  /// visibility over shoulder, hip, knee and ankle.
  static String visibleSide(List<PoseFrame> frames) {
    var left = 0.0, right = 0.0;
    for (final f in frames) {
      for (final (l, r) in const [
        (PoseLandmarkIndex.leftShoulder, PoseLandmarkIndex.rightShoulder),
        (PoseLandmarkIndex.leftHip, PoseLandmarkIndex.rightHip),
        (PoseLandmarkIndex.leftKnee, PoseLandmarkIndex.rightKnee),
        (PoseLandmarkIndex.leftAnkle, PoseLandmarkIndex.rightAnkle),
      ]) {
        left += f.point(l).visibility;
        right += f.point(r).visibility;
      }
    }
    return right > left ? 'right' : 'left';
  }

  /// Whichever of hips / wrists travels further vertically drives rep
  /// detection: hips for squats and deadlifts, wrists for presses and curls.
  static _Tracked _dominantPoint(List<PoseFrame> frames) {
    double range(_Tracked t) {
      final ys = [
        for (final f in frames) _midY(f, t, _signalMinVisibility),
      ].whereType<double>().toList();
      if (ys.length < 2) return 0;
      return ys.reduce(math.max) - ys.reduce(math.min);
    }

    return range(_Tracked.wrist) > range(_Tracked.hip)
        ? _Tracked.wrist
        : _Tracked.hip;
  }

  static List<PoseRep> _segmentReps(
    List<PoseFrame> frames,
    List<double> signal, {
    required double torso,
    required String? side,
    required bool frontal,
  }) {
    if (signal.any((v) => v.isNaN)) return const [];
    final range = signal.reduce(math.max) - signal.reduce(math.min);
    final delta = math.max(_minSwing * torso, _swingFraction * range);
    if (range < delta) return const [];

    final turns = PoseSignal.turningPoints(signal, delta);
    final reps = <PoseRep>[];
    // A rep is three consecutive turning points; consecutive reps share one.
    for (var i = 0; i + 2 < turns.length; i += 2) {
      final a = turns[i], b = turns[i + 1], c = turns[i + 2];
      final trio = [a, b, c];
      final lowest = trio.reduce((p, q) => signal[p] >= signal[q] ? p : q);
      final highest = trio.reduce((p, q) => signal[p] <= signal[q] ? p : q);
      final up = _upwardHalf(frames, signal, a, b, c, torso);
      final travel = math.min(
        (signal[a] - signal[b]).abs(),
        (signal[c] - signal[b]).abs(),
      );
      final first = _moving(frames, signal, b, a, travel);
      final second = _moving(frames, signal, b, c, travel);
      final lowestFrame = frames[lowest];
      reps.add(
        PoseRep(
          startMs: frames[a].tMs,
          turnMs: frames[b].tMs,
          endMs: frames[c].tMs,
          lowestMs: frames[lowest].tMs,
          highestMs: frames[highest].tMs,
          anglesAtLowest: anglesAt(frames[lowest], side),
          anglesAtHighest: anglesAt(frames[highest], side),
          concentricMeanSpeed: up?.mean,
          concentricPeakSpeed: up?.peak,
          rangeOfMotionTorso: up?.travel,
          stickingPointMs: up?.sticking?.tMs,
          stickingPointHeight: up?.sticking == null
              ? null
              : (up!.sticking!.height * 100).roundToDouble() / 100,
          hipBelowKneeTorso: _hipBelowKnee(lowestFrame, side, torso),
          kneeAsymmetryDeg: frontal ? _kneeAsymmetry(lowestFrame) : null,
          barTiltTorso: frontal ? _wristTilt(lowestFrame, torso) : null,
          firstMoveMs: first.endMs - first.startMs,
          turnPauseMs: second.startMs - first.endMs,
          secondMoveMs: second.endMs - second.startMs,
        ),
      );
    }
    return reps;
  }

  /// Share of the rep's travel counted as standing still at either end.
  static const _holdZone = 0.07;

  /// When the tracked point really moves between the reversal [turn] and the
  /// outer turning point [outer] (before or after it): from hold to hold. The
  /// zones are crossed at the half's own average speed. [travel] = the smaller
  /// of the rep's two halves: walking the bar out or re-racking moves the outer
  /// point further than the lift did.
  static ({int startMs, int endMs}) _moving(
    List<PoseFrame> frames,
    List<double> signal,
    int turn,
    int outer,
    double travel,
  ) {
    final from = math.min(turn, outer), to = math.max(turn, outer);
    double done(int i) {
      final fromTurn = (signal[i] - signal[turn]).abs() / travel;
      return from == turn ? fromTurn : 1 - fromTurn;
    }

    double crossing(int i, double at) {
      final d = done(i + 1) - done(i);
      final f = d <= 0 ? 0.0 : ((at - done(i)) / d).clamp(0.0, 1.0);
      return frames[i].tMs + f * (frames[i + 1].tMs - frames[i].tMs);
    }

    var leave = from;
    for (var i = from; i < to; i++) {
      if (done(i) <= _holdZone) leave = i;
    }
    var arrive = leave + 1;
    while (arrive < to && done(arrive) < 1 - _holdZone) {
      arrive++;
    }
    final start = crossing(leave, _holdZone);
    final end = crossing(arrive - 1, 1 - _holdZone);
    final zoneMs = (end - start) * _holdZone / (1 - 2 * _holdZone);
    return (
      startMs: math.max(start - zoneMs, frames[from].tMs).round(),
      endMs: math.min(end + zoneMs, frames[to].tMs).round(),
    );
  }

  /// The half of the rep where the tracked point rises on screen (the lift
  /// itself: out of the hole, off the chest, off the floor): of the two halves
  /// between the three turning points, the one where y decreases.
  static ({
    double mean,
    double peak,
    double travel,
    ({int tMs, double height})? sticking,
  })?
  _upwardHalf(
    List<PoseFrame> frames,
    List<double> signal,
    int a,
    int b,
    int c,
    double torso,
  ) {
    final (from, to) = signal[b] < signal[a] ? (a, b) : (b, c);
    final travel = (signal[from] - signal[to]) / torso;
    if (travel <= 0 || frames[to].tMs <= frames[from].tMs) return null;
    final seconds = _movingSeconds(frames, signal, from, to);
    // Speed of each sample interval, in torso lengths per second.
    final speeds = <({int i, double v})>[];
    var peak = 0.0;
    for (var i = from; i < to; i++) {
      final dt = (frames[i + 1].tMs - frames[i].tMs) / 1000;
      if (dt <= 0) continue;
      final v = (signal[i] - signal[i + 1]) / torso / dt;
      speeds.add((i: i, v: v));
      peak = math.max(peak, v);
    }
    final sticking = _stickingPoint(speeds, peak);
    return (
      mean: travel * _movingFraction / seconds,
      peak: peak,
      travel: travel,
      sticking: sticking == null
          ? null
          : (
              tMs: (frames[sticking].tMs + frames[sticking + 1].tMs) ~/ 2,
              height:
                  ((signal[from] -
                              (signal[sticking] + signal[sticking + 1]) / 2) /
                          (signal[from] - signal[to]))
                      .clamp(0.0, 1.0),
            ),
    );
  }

  /// The lift is timed between 10 % and 90 % of its travel, so a tempo pause
  /// at the bottom (or a lockout hold at the top) isn't counted as slow bar
  /// speed. The turning points only say where the signal peaked, not when the
  /// bar actually started or stopped moving.
  static const _movingFraction = 0.8;

  /// Seconds the tracked point takes to cover [_movingFraction] of the lift
  /// from index [from] (bottom) to [to] (top), crossings interpolated between
  /// samples.
  static double _movingSeconds(
    List<PoseFrame> frames,
    List<double> signal,
    int from,
    int to,
  ) {
    final travel = signal[from] - signal[to];
    final leaveY = signal[from] - 0.1 * travel;
    final arriveY = signal[from] - 0.9 * travel;
    // Last sample still near the bottom: noise inside a pause can dip below the
    // threshold early, so the first crossing would swallow part of the pause.
    var lastLow = from;
    for (var i = from; i <= to; i++) {
      if (signal[i] >= leaveY) lastLow = i;
    }
    var firstHigh = to;
    for (var i = lastLow; i <= to; i++) {
      if (signal[i] <= arriveY) {
        firstHigh = i;
        break;
      }
    }
    double crossing(int i, double y) {
      if (i + 1 > to) return frames[i].tMs / 1000;
      final d = signal[i] - signal[i + 1];
      if (d <= 0) return frames[i].tMs / 1000;
      final f = ((signal[i] - y) / d).clamp(0.0, 1.0);
      return (frames[i].tMs + f * (frames[i + 1].tMs - frames[i].tMs)) / 1000;
    }

    final start = crossing(lastLow, leaveY);
    final end = firstHigh == lastLow
        ? frames[to].tMs / 1000
        : crossing(math.max(lastLow, firstHigh - 1), arriveY);
    final seconds = end - start;
    // Degenerate (noisy) signal: fall back to the whole half.
    return seconds > 0 ? seconds : (frames[to].tMs - frames[from].tMs) / 1000;
  }

  /// A sticking point must slow the bar by at least this fraction of the
  /// rep's peak speed, with a faster moment both before and after it.
  static const _stickingDipFraction = 0.15;

  /// The sticking point of an upward half: the slowest interval that has a
  /// clearly faster interval both before it (the bar got going) and after it
  /// (it re-accelerated). The usual slow-down at lockout has nothing faster
  /// after it, so it is never reported. Returns the interval's start index in
  /// the frames, or null for a smooth rep (or too few samples to tell).
  static int? _stickingPoint(List<({int i, double v})> speeds, double peak) {
    if (speeds.length < 3 || peak <= 0) return null;
    final dip = _stickingDipFraction * peak;
    int? best;
    double? bestV;
    for (var k = 1; k < speeds.length - 1; k++) {
      final v = speeds[k].v;
      if (bestV != null && v >= bestV) continue;
      var before = double.negativeInfinity, after = double.negativeInfinity;
      for (var j = 0; j < k; j++) {
        before = math.max(before, speeds[j].v);
      }
      for (var j = k + 1; j < speeds.length; j++) {
        after = math.max(after, speeds[j].v);
      }
      if (before - v >= dip && after - v >= dip) {
        best = speeds[k].i;
        bestV = v;
      }
    }
    return best;
  }

  /// Hip height below the knee (torso lengths, > 0 = hip lower than the knee),
  /// on the visible [side]; null when hip or knee weren't seen.
  static double? _hipBelowKnee(PoseFrame f, String? side, double torso) {
    final left = side != 'right';
    final hip = f.point(
      left ? PoseLandmarkIndex.leftHip : PoseLandmarkIndex.rightHip,
    );
    final knee = f.point(
      left ? PoseLandmarkIndex.leftKnee : PoseLandmarkIndex.rightKnee,
    );
    if (hip.visibility < minVisibility || knee.visibility < minVisibility) {
      return null;
    }
    return ((hip.y - knee.y) / torso * 100).roundToDouble() / 100;
  }

  /// Difference between the left and right knee angles, when both legs were seen.
  static double? _kneeAsymmetry(PoseFrame f) {
    final l = anglesAt(f, 'left').knee, r = anglesAt(f, 'right').knee;
    if (l == null || r == null) return null;
    return ((l - r).abs() * 10).roundToDouble() / 10;
  }

  /// Height difference between the two wrists (torso lengths): an uneven bar.
  static double? _wristTilt(PoseFrame f, double torso) {
    final l = f.point(PoseLandmarkIndex.leftWrist);
    final r = f.point(PoseLandmarkIndex.rightWrist);
    if (l.visibility < minVisibility || r.visibility < minVisibility) {
      return null;
    }
    return ((l.y - r.y).abs() / torso * 100).roundToDouble() / 100;
  }

  /// `side`, `oblique` or `front` from the median shoulder width in torso
  /// lengths (a shoulder width near 0 means a pure side view).
  static String? _cameraView(List<PoseFrame> frames, double torso) {
    final widths = <double>[];
    for (final f in frames) {
      final l = f.point(PoseLandmarkIndex.leftShoulder);
      final r = f.point(PoseLandmarkIndex.rightShoulder);
      if (l.visibility < minVisibility || r.visibility < minVisibility) {
        continue;
      }
      widths.add((l.x - r.x).abs() / torso);
    }
    if (widths.isEmpty) return null;
    widths.sort();
    final median = widths[widths.length ~/ 2];
    if (median < 0.35) return 'side';
    if (median > 0.7) return 'front';
    return 'oblique';
  }

  /// Sideways and vertical travel of the wrist midpoint in torso lengths: the
  /// median over the reps, so unracking and racking are not counted as drift.
  /// The whole clip when no rep was found.
  static ({double lateral, double vertical})? _barPath(
    List<PoseFrame> frames,
    List<({double x, double y})?> wrists,
    List<PoseRep> reps,
    double torso,
  ) {
    ({double x, double y})? travel(int fromMs, int toMs) {
      final points = [
        for (var i = 0; i < frames.length; i++)
          if (frames[i].tMs >= fromMs && frames[i].tMs <= toMs) ?wrists[i],
      ];
      if (points.length < 3) return null;
      double span(Iterable<double> v) =>
          v.reduce(math.max) - v.reduce(math.min);
      return (x: span(points.map((p) => p.x)), y: span(points.map((p) => p.y)));
    }

    var spans = [for (final r in reps) ?travel(r.startMs, r.endMs)];
    if (spans.isEmpty) {
      spans = [?travel(frames.first.tMs, frames.last.tMs)];
    }
    if (spans.isEmpty) return null;
    double median(Iterable<double> values) {
      final v = values.toList()..sort();
      final m = (v[(v.length - 1) ~/ 2] + v[v.length ~/ 2]) / 2;
      return (m / torso * 100).roundToDouble() / 100;
    }

    return (
      lateral: median(spans.map((s) => s.x)),
      vertical: median(spans.map((s) => s.y)),
    );
  }
}

enum _Tracked { hip, wrist }
