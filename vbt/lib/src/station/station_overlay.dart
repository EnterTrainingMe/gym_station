import 'dart:math' as math;

import '../bar_speed/bar_speed_analysis.dart';
import '../pose/pose_analysis.dart';
import '../pose/pose_metrics.dart';
import '../pose/pose_signal.dart';
import '../pose/pose_skeleton.dart';

/// What the gym station's screen draws over a set, as JSON (gym_station `docs/protocol.md`, "Overlay"). One mapping for the
/// phone and for the station, which measures its clips with this same package (`bin/station_vbt.dart`).

double _r3(double v) => (v * 1000).roundToDouble() / 1000;

/// Bar speed as the screen's velocity series: `{series: [{t, v}], summary, unit, startS, endS}`. The analysis is on the
/// measured video's timeline; [trimOffsetMs] (where that video starts in the station's clip) is added to every time.
/// Null when there is nothing to draw.
Map<String, Object?>? stationMeasuresJson(
  BarSpeedAnalysis analysis, {
  int trimOffsetMs = 0,
  int maxPoints = 400, // keeps the message small
}) {
  final n = analysis.velocity.length;
  if (n < 2) return null;
  final stride = math.max(1, (n / maxPoints).ceil());
  double tAt(int i) =>
      (analysis.startMs + i * analysis.stepMs + trimOffsetMs) / 1000;
  final reps = analysis.reps;
  return {
    'unit': 'm/s',
    'series': [
      for (var i = 0; i < n; i += stride)
        {'t': _r3(tAt(i)), 'v': _r3(analysis.velocity[i])},
    ],
    'summary': {
      'reps': reps.length,
      'meanVelocity': reps.isEmpty
          ? null
          : reps.map((r) => r.meanVelocity).reduce((a, b) => a + b) /
                reps.length,
      'peakVelocity': reps.isEmpty
          ? null
          : reps.map((r) => r.peakVelocity).reduce(math.max),
    },
    'startS': tAt(0),
    'endS': tAt(n - 1),
  };
}

/// A bodyweight movement (air squat...) has no plate to give a scale, so the numbers come from the hips: vertical speed in
/// torso lengths per second (up = positive), reps from the keypoint rep detector. Null when the body was not seen.
Map<String, Object?>? stationPoseMeasuresJson(
  PoseAnalysis analysis, {
  int trimOffsetMs = 0,
  int maxPoints = 400,
}) {
  final frames = [
    for (final f in analysis.frames) f.isotropic(analysis.summary.aspectRatio),
  ];
  final torso = PoseMetrics.medianTorsoLength(frames);
  if (frames.length < 3 || torso == null) return null;
  final y = PoseSignal.smooth([
    for (final f in frames)
      () {
        final seen = [
          f.point(PoseLandmarkIndex.leftHip),
          f.point(PoseLandmarkIndex.rightHip),
        ].where((p) => p.visibility >= PoseMetrics.minVisibility).toList();
        return seen.isEmpty
            ? double.nan
            : seen.map((p) => p.y).reduce((a, b) => a + b) / seen.length;
      }(),
  ]);
  if (y.any((v) => v.isNaN)) return null; // nothing seen at all
  final all = <({double t, double v})>[
    for (var i = 1; i < frames.length; i++)
      if (frames[i].tMs > frames[i - 1].tMs)
        (
          t: _r3((frames[i].tMs + trimOffsetMs) / 1000),
          v: _r3(
            -(y[i] - y[i - 1]) /
                torso /
                ((frames[i].tMs - frames[i - 1].tMs) / 1000),
          ),
        ),
  ];
  if (all.length < 2) return null;
  final stride = math.max(1, (all.length / maxPoints).ceil());
  final reps = analysis.summary.reps;
  final up = reps.map((r) => r.concentricMeanSpeed).whereType<double>();
  final peaks = reps.map((r) => r.concentricPeakSpeed).whereType<double>();
  return {
    'unit': 'torso/s',
    'series': [
      for (var i = 0; i < all.length; i += stride)
        {'t': all[i].t, 'v': all[i].v},
    ],
    'summary': {
      'reps': reps.length,
      'meanVelocity': up.isEmpty
          ? null
          : up.reduce((a, b) => a + b) / up.length,
      'peakVelocity': peaks.isEmpty ? null : peaks.reduce(math.max),
    },
    'startS': all.first.t,
    'endS': all.last.t,
  };
}

/// Everything measured on a clip, as the station stores it next to the clip: the bar speed (else, once it is known there
/// is no bar, the hips' speed: [bodyMeasures]), the skeleton (`[[t, x1,y1 .. x12,y12]]`, null when unseen) and, with
/// [withRange], the part of the clip that was measured. Times are moved by [offsetMs] onto the station's clip.
Map<String, Object?> stationOverlayJson({
  PoseAnalysis? pose,
  BarSpeedAnalysis? bar,
  int offsetMs = 0,
  bool bodyMeasures = true,
  bool withRange = true,
  int maxFrames = 600, // 60 s of keypoints, under the station's 1 MB
}) {
  final m =
      (bar == null ? null : stationMeasuresJson(bar, trimOffsetMs: offsetMs)) ??
      (pose == null || !bodyMeasures
          ? null
          : stationPoseMeasuresJson(pose, trimOffsetMs: offsetMs));
  final durationMs = pose?.summary.durationMs;
  final frames = pose?.frames ?? const <PoseFrame>[];
  final stride = math.max(1, (frames.length / maxFrames).ceil());
  final start = durationMs == null ? (m?['startS']) : offsetMs / 1000;
  final end = durationMs == null
      ? (m?['endS'])
      : (offsetMs + durationMs) / 1000;
  return {
    if (withRange && start != null && end != null)
      'range': {'start': start, 'end': end},
    'measures': ?m,
    if (frames.isNotEmpty)
      'pose': [
        for (var i = 0; i < frames.length; i += stride)
          [
            _r3((frames[i].tMs + offsetMs) / 1000),
            for (final joint in kPoseJoints)
              ...() {
                final p = frames[i].point(joint);
                return p.visibility < PoseMetrics.minVisibility
                    ? const <double?>[null, null]
                    : <double?>[_r3(p.x), _r3(p.y)];
              }(),
          ],
      ],
  };
}
