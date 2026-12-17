import 'dart:math' as math;

import '../pose/pose_analysis.dart';
import '../pose/pose_metrics.dart';
import 'package:meta/meta.dart';

import 'live_cue_rule.dart';

/// What the live coach reads from one skeleton. Heights are in torso lengths
/// with "up" positive (screen y points down), so they compare across phones
/// and distances. A null value = the joints weren't seen in this frame.
@immutable
class LivePoseFeatures {
  const LivePoseFeatures({
    required this.tMs,
    required this.torso,
    this.hipHeight,
    this.wristHeight,
    this.shoulderHeight,
    this.centerX,
    this.centerY,
    this.shoulderWidth,
    this.anklesSeen = false,
    this.values = const {},
  });

  final int tMs;

  /// Shoulder→hip length (normalized screen units) used for this frame.
  final double torso;
  final double? hipHeight;
  final double? wristHeight;
  final double? shoulderHeight;

  /// Torso midpoint (shoulders↔hips) in torso lengths: the body's position,
  /// for the "athlete is set and still" check that arms the coach.
  final double? centerX;
  final double? centerY;

  /// |left shoulder x − right shoulder x| / torso: ~0 side view, ~1 front
  /// (0 when only one shoulder is seen).
  final double? shoulderWidth;
  final bool anklesSeen;

  /// Per-frame [LiveMetric]s (rep-level ones are computed by the engine).
  final Map<LiveMetric, double> values;
}

/// Turns frames into [LivePoseFeatures], keeping a little state across frames:
/// the side of the body the camera sees (smoothed so it doesn't flip on one
/// noisy frame) and the torso length (EMA, the yardstick for distances).
class LivePoseFeatureExtractor {
  LivePoseFeatureExtractor({this.aspectRatio = 1});

  /// Width / height of the analysed image. Keypoints are normalized per axis,
  /// so in a 9:16 portrait frame one x unit is 0.56 of a y unit: x is scaled by
  /// this before any angle or distance, else every angle is skewed.
  final double aspectRatio;

  static const _minVis = PoseMetrics.minVisibility;

  double? _torso;
  double _leftVis = 0;
  double _rightVis = 0;

  String get side => _rightVis > _leftVis ? 'right' : 'left';

  LivePoseFeatures? extract(PoseFrame raw) {
    final f = aspectRatio == 1 ? raw : _isotropic(raw);
    _updateSide(f);
    final torso = _updateTorso(f);
    if (torso == null) return null;
    final left = side == 'left';
    PosePoint p(int l, int r) => f.point(left ? l : r);
    bool seen(PosePoint q) => q.visibility >= _minVis;

    final shoulder = p(
      PoseLandmarkIndex.leftShoulder,
      PoseLandmarkIndex.rightShoulder,
    );
    final hip = p(PoseLandmarkIndex.leftHip, PoseLandmarkIndex.rightHip);
    final knee = p(PoseLandmarkIndex.leftKnee, PoseLandmarkIndex.rightKnee);
    final ear = p(PoseLandmarkIndex.leftEar, PoseLandmarkIndex.rightEar);

    final angles = PoseMetrics.anglesAt(f, side);
    final values = <LiveMetric, double>{
      LiveMetric.kneeAngle: ?angles.knee,
      LiveMetric.hipAngle: ?angles.hip,
      LiveMetric.elbowAngle: ?angles.elbow,
      LiveMetric.torsoLean: ?angles.torsoLean,
    };
    if (seen(hip) && seen(knee)) {
      values[LiveMetric.hipBelowKnee] = (hip.y - knee.y) / torso;
    }
    if (seen(hip) && seen(shoulder) && seen(ear)) {
      values[LiveMetric.neckAngle] = PoseMetrics.angleDegrees(
        hip,
        shoulder,
        ear,
      );
    }

    final lk = f.point(PoseLandmarkIndex.leftKnee);
    final rk = f.point(PoseLandmarkIndex.rightKnee);
    final la = f.point(PoseLandmarkIndex.leftAnkle);
    final ra = f.point(PoseLandmarkIndex.rightAnkle);
    final anklesSeen = seen(la) && seen(ra);
    if (seen(lk) && seen(rk) && anklesSeen) {
      final ankleW = (la.x - ra.x).abs();
      if (ankleW > 0.02) {
        values[LiveMetric.kneeWidthRatio] = (lk.x - rk.x).abs() / ankleW;
      }
    }
    final hipMid = _mid(
      f,
      PoseLandmarkIndex.leftHip,
      PoseLandmarkIndex.rightHip,
    );
    if (hipMid != null && anklesSeen) {
      values[LiveMetric.lateralShift] =
          (hipMid.x - (la.x + ra.x) / 2).abs() / torso;
    }

    final wristMid = _mid(
      f,
      PoseLandmarkIndex.leftWrist,
      PoseLandmarkIndex.rightWrist,
    );
    final shoulderMid = _mid(
      f,
      PoseLandmarkIndex.leftShoulder,
      PoseLandmarkIndex.rightShoulder,
    );
    final ls = f.point(PoseLandmarkIndex.leftShoulder);
    final rs = f.point(PoseLandmarkIndex.rightShoulder);
    return LivePoseFeatures(
      tMs: f.tMs,
      torso: torso,
      hipHeight: hipMid == null ? null : -hipMid.y / torso,
      wristHeight: wristMid == null ? null : -wristMid.y / torso,
      shoulderHeight: shoulderMid == null ? null : -shoulderMid.y / torso,
      centerX: shoulderMid == null || hipMid == null
          ? null
          : (shoulderMid.x + hipMid.x) / 2 / torso,
      centerY: shoulderMid == null || hipMid == null
          ? null
          : (shoulderMid.y + hipMid.y) / 2 / torso,
      // One shoulder hidden behind the other = a side view.
      shoulderWidth: seen(ls) && seen(rs)
          ? (ls.x - rs.x).abs() / torso
          : seen(ls) || seen(rs)
          ? 0
          : null,
      anklesSeen: seen(la) || seen(ra),
      values: values,
    );
  }

  void _updateSide(PoseFrame f) {
    var l = 0.0, r = 0.0;
    for (final (a, b) in const [
      (PoseLandmarkIndex.leftShoulder, PoseLandmarkIndex.rightShoulder),
      (PoseLandmarkIndex.leftHip, PoseLandmarkIndex.rightHip),
      (PoseLandmarkIndex.leftKnee, PoseLandmarkIndex.rightKnee),
      (PoseLandmarkIndex.leftAnkle, PoseLandmarkIndex.rightAnkle),
    ]) {
      l += f.point(a).visibility;
      r += f.point(b).visibility;
    }
    const keep = 0.85;
    _leftVis = _leftVis * keep + l * (1 - keep);
    _rightVis = _rightVis * keep + r * (1 - keep);
  }

  double? _updateTorso(PoseFrame f) {
    final s = _mid(
      f,
      PoseLandmarkIndex.leftShoulder,
      PoseLandmarkIndex.rightShoulder,
    );
    final h = _mid(f, PoseLandmarkIndex.leftHip, PoseLandmarkIndex.rightHip);
    if (s != null && h != null) {
      final d = math.sqrt(math.pow(s.x - h.x, 2) + math.pow(s.y - h.y, 2));
      if (d > 0.01) {
        final t = _torso;
        // Slow EMA: the torso projects shorter when the athlete leans towards
        // the camera, the yardstick shouldn't follow that within a rep.
        _torso = t == null ? d : t * 0.95 + d * 0.05;
      }
    }
    return _torso;
  }

  PoseFrame _isotropic(PoseFrame f) {
    final v = List<double>.of(f.values);
    for (var i = 0; i < v.length; i += PoseLandmarkIndex.valuesPerLandmark) {
      v[i] *= aspectRatio;
    }
    return PoseFrame(tMs: f.tMs, values: v);
  }

  static PosePoint? _mid(PoseFrame f, int l, int r) {
    final a = f.point(l), b = f.point(r);
    final seenA = a.visibility >= _minVis, seenB = b.visibility >= _minVis;
    if (seenA && seenB) {
      return PosePoint((a.x + b.x) / 2, (a.y + b.y) / 2, 1);
    }
    if (seenA) return a;
    if (seenB) return b;
    return null;
  }
}
