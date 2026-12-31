import 'dart:convert';
import 'dart:math' as math;

import '../phases/lift_phase.dart';
import 'coach_annotations.dart';
import 'package:meta/meta.dart';

/// Landmark slots of a [PoseFrame]: the BlazePose 33-point layout. The detector
/// (MoveNet) only fills the joints below; the other slots stay at likelihood 0.
abstract final class PoseLandmarkIndex {
  static const nose = 0;
  static const leftEar = 7;
  static const rightEar = 8;
  static const leftShoulder = 11;
  static const rightShoulder = 12;
  static const leftElbow = 13;
  static const rightElbow = 14;
  static const leftWrist = 15;
  static const rightWrist = 16;
  static const leftHip = 23;
  static const rightHip = 24;
  static const leftKnee = 25;
  static const rightKnee = 26;
  static const leftAnkle = 27;
  static const rightAnkle = 28;

  static const count = 33;
  static const valuesPerLandmark = 3; // x, y, likelihood
  static const valuesPerFrame = count * valuesPerLandmark;
}

/// One landmark of one [PoseFrame]: [x]/[y] normalized to the video frame
/// (0..1, origin top-left), [visibility] the detector's likelihood (0..1).
@immutable
class PosePoint {
  const PosePoint(this.x, this.y, this.visibility);
  final double x;
  final double y;
  final double visibility;

  static PosePoint lerp(PosePoint a, PosePoint b, double t) => PosePoint(
    a.x + (b.x - a.x) * t,
    a.y + (b.y - a.y) * t,
    a.visibility + (b.visibility - a.visibility) * t,
  );
}

/// The skeleton at one instant: [tMs] is the position in the video and
/// [values] a flat `[x, y, likelihood] * 33` (compact on the wire — a 30 s clip
/// is ~300 frames).
@immutable
class PoseFrame {
  // ignore: prefer_const_constructors_in_immutables — the length assert isn't const.
  PoseFrame({required this.tMs, required this.values})
    : assert(values.length == PoseLandmarkIndex.valuesPerFrame);

  final int tMs;
  final List<double> values;

  PosePoint point(int landmark) {
    final i = landmark * PoseLandmarkIndex.valuesPerLandmark;
    return PosePoint(values[i], values[i + 1], values[i + 2]);
  }

  /// The same points with x in image heights, like y. Points are stored in
  /// 0..1 of each side of the picture: in a portrait frame an x unit is shorter
  /// than a y unit, so any angle or slanted distance needs this first.
  /// [aspectRatio] = picture width / height; null = unknown, left as is.
  PoseFrame isotropic(double? aspectRatio) {
    if (aspectRatio == null || aspectRatio == 1) return this;
    return PoseFrame(
      tMs: tMs,
      values: [
        for (final (i, v) in values.indexed)
          i % PoseLandmarkIndex.valuesPerLandmark == 0 ? v * aspectRatio : v,
      ],
    );
  }

  factory PoseFrame.fromJson(Map<String, dynamic> json) => PoseFrame(
    tMs: (json['t'] as num).toInt(),
    values: (json['p'] as List).map((v) => (v as num).toDouble()).toList(),
  );

  Map<String, dynamic> toJson() => {'t': tMs, 'p': values};
}

/// A moment worth showing an LLM (and the user), by video position.
@immutable
class PoseKeyFrame {
  const PoseKeyFrame({required this.tMs, required this.label});
  final int tMs;
  final String label;

  factory PoseKeyFrame.fromJson(Map<String, dynamic> json) => PoseKeyFrame(
    tMs: (json['t'] as num).toInt(),
    label: json['label'] as String,
  );

  Map<String, dynamic> toJson() => {'t': tMs, 'label': label};
}

/// Joint angles in degrees at one instant, from the side of the body the
/// camera sees best. Null where the joints weren't reliably visible.
@immutable
class PoseAngles {
  const PoseAngles({this.knee, this.hip, this.elbow, this.torsoLean});
  final double? knee;
  final double? hip;
  final double? elbow;

  /// Torso inclination from vertical (0 = upright).
  final double? torsoLean;

  factory PoseAngles.fromJson(Map<String, dynamic> json) => PoseAngles(
    knee: (json['knee'] as num?)?.toDouble(),
    hip: (json['hip'] as num?)?.toDouble(),
    elbow: (json['elbow'] as num?)?.toDouble(),
    torsoLean: (json['torsoLean'] as num?)?.toDouble(),
  );

  Map<String, dynamic> toJson() => {
    'knee': ?knee,
    'hip': ?hip,
    'elbow': ?elbow,
    'torsoLean': ?torsoLean,
  };
}

/// One repetition: a full cycle between three consecutive turning points of
/// the dominant movement signal.
@immutable
class PoseRep {
  const PoseRep({
    required this.startMs,
    required this.turnMs,
    required this.endMs,
    required this.lowestMs,
    required this.highestMs,
    this.anglesAtLowest,
    this.anglesAtHighest,
    this.concentricMeanSpeed,
    this.concentricPeakSpeed,
    this.rangeOfMotionTorso,
    this.stickingPointMs,
    this.stickingPointHeight,
    this.hipBelowKneeTorso,
    this.kneeAsymmetryDeg,
    this.barTiltTorso,
    this.firstMoveMs,
    this.turnPauseMs,
    this.secondMoveMs,
  });

  final int startMs;

  /// The reversal between the two phases.
  final int turnMs;
  final int endMs;

  /// When the tracked point was lowest / highest on screen during the rep.
  final int lowestMs;
  final int highestMs;
  final PoseAngles? anglesAtLowest;
  final PoseAngles? anglesAtHighest;

  /// Speed of the tracked point (bar for presses, hips for squat/deadlift) over
  /// the upward half of the rep, in torso lengths per second: mean and peak.
  /// A proxy for bar velocity that does not need the camera distance.
  final double? concentricMeanSpeed;
  final double? concentricPeakSpeed;

  /// Vertical travel of the tracked point during the upward half, in torso lengths.
  final double? rangeOfMotionTorso;

  /// The sticking point of the upward half: when the tracked point slowed down
  /// the most before speeding up again, and how far up the lift it was (0 =
  /// bottom, 1 = top). Null for a smooth rep, or one with too few samples to tell
  /// (at ~10 samples/s a short dip can be missed).
  final int? stickingPointMs;
  final double? stickingPointHeight;

  /// Hip height below the knee at the lowest point, in torso lengths (> 0: the
  /// hip passed below the knee line, a squat depth proxy; side view only).
  final double? hipBelowKneeTorso;

  /// |left knee angle - right knee angle| at the lowest point, in degrees, and the
  /// height difference between the two wrists, in torso lengths. Only measured
  /// when the camera faces the lifter (see [PoseSummary.cameraView]).
  final double? kneeAsymmetryDeg;
  final double? barTiltTorso;

  /// The tempo: time really moving in each half, and standing still at the
  /// reversal between them. [startMs], [turnMs] and [endMs] are only where the
  /// signal peaked, anywhere inside a hold. Null on analyses made before
  /// 2026-12-31.
  final int? firstMoveMs;
  final int? turnPauseMs;
  final int? secondMoveMs;

  int get firstPhaseMs => firstMoveMs ?? turnMs - startMs;
  int get secondPhaseMs => secondMoveMs ?? endMs - turnMs;
  int get durationMs => endMs - startMs;

  factory PoseRep.fromJson(Map<String, dynamic> json) => PoseRep(
    startMs: (json['startMs'] as num).toInt(),
    turnMs: (json['turnMs'] as num).toInt(),
    endMs: (json['endMs'] as num).toInt(),
    lowestMs: (json['lowestMs'] as num).toInt(),
    highestMs: (json['highestMs'] as num).toInt(),
    anglesAtLowest: json['anglesAtLowest'] == null
        ? null
        : PoseAngles.fromJson(json['anglesAtLowest'] as Map<String, dynamic>),
    anglesAtHighest: json['anglesAtHighest'] == null
        ? null
        : PoseAngles.fromJson(json['anglesAtHighest'] as Map<String, dynamic>),
    concentricMeanSpeed: (json['concentricMeanSpeed'] as num?)?.toDouble(),
    concentricPeakSpeed: (json['concentricPeakSpeed'] as num?)?.toDouble(),
    rangeOfMotionTorso: (json['rangeOfMotionTorso'] as num?)?.toDouble(),
    stickingPointMs: (json['stickingPointMs'] as num?)?.toInt(),
    stickingPointHeight: (json['stickingPointHeight'] as num?)?.toDouble(),
    hipBelowKneeTorso: (json['hipBelowKneeTorso'] as num?)?.toDouble(),
    kneeAsymmetryDeg: (json['kneeAsymmetryDeg'] as num?)?.toDouble(),
    barTiltTorso: (json['barTiltTorso'] as num?)?.toDouble(),
    firstMoveMs: (json['firstMoveMs'] as num?)?.toInt(),
    turnPauseMs: (json['turnPauseMs'] as num?)?.toInt(),
    secondMoveMs: (json['secondMoveMs'] as num?)?.toInt(),
  );

  Map<String, dynamic> toJson() => {
    'startMs': startMs,
    'turnMs': turnMs,
    'endMs': endMs,
    'lowestMs': lowestMs,
    'highestMs': highestMs,
    'anglesAtLowest': ?anglesAtLowest?.toJson(),
    'anglesAtHighest': ?anglesAtHighest?.toJson(),
    'concentricMeanSpeed': ?concentricMeanSpeed,
    'concentricPeakSpeed': ?concentricPeakSpeed,
    'rangeOfMotionTorso': ?rangeOfMotionTorso,
    'stickingPointMs': ?stickingPointMs,
    'stickingPointHeight': ?stickingPointHeight,
    'hipBelowKneeTorso': ?hipBelowKneeTorso,
    'kneeAsymmetryDeg': ?kneeAsymmetryDeg,
    'barTiltTorso': ?barTiltTorso,
    'firstMoveMs': ?firstMoveMs,
    'turnPauseMs': ?turnPauseMs,
    'secondMoveMs': ?secondMoveMs,
  };
}

/// What the on-device analysis concluded, stored next to the raw frames and
/// (in trimmed form, see [toMetricsJson]) sent to the LLM coach.
@immutable
class PoseSummary {
  const PoseSummary({
    this.reps = const [],
    this.trackedPoint = 'hip',
    this.side,
    this.barLateralDriftTorso,
    this.barVerticalTravelTorso,
    this.barPathFidelity,
    this.cameraView,
    this.keyFrames = const [],
    this.durationMs = 0,
    this.detectedFrames = 0,
    this.analyzer,
    this.aspectRatio,
  });

  final List<PoseRep> reps;

  /// Which point drove rep detection: `hip` (squat, deadlift...) or `wrist`
  /// (presses, curls, rows...).
  final String trackedPoint;

  /// `left` / `right`: the side of the body the camera sees best.
  final String? side;

  /// Sideways / vertical travel of the wrist midpoint (the bar path), in
  /// torso lengths so it doesn't depend on how far the camera is.
  final double? barLateralDriftTorso;
  final double? barVerticalTravelTorso;

  /// 0..1: share of the samples where the wrists were really tracked. Null on
  /// analyses made before it existed.
  final double? barPathFidelity;

  /// Below this the bar path is not reported (calibrated on 60 real sets).
  static const minBarPathFidelity = 0.7;

  static bool isPoorTracking(double? fidelity) =>
      fidelity != null && fidelity < minBarPathFidelity;

  /// Reps are read off the wrists, and the wrists were poorly tracked: speeds
  /// and travel are noise too.
  bool get wristNumbersUnreliable =>
      trackedPoint == 'wrist' && isPoorTracking(barPathFidelity);

  /// How the camera faces the lifter, from the shoulder width in torso lengths:
  /// `side` (< 0.35), `oblique`, `front` (> 0.7, or from behind). Left/right
  /// metrics are only measured in `front`; 2D angles are least trustworthy in `oblique`.
  final String? cameraView;
  final List<PoseKeyFrame> keyFrames;
  final int durationMs;
  final int detectedFrames;

  /// How the keypoints were produced (`model`, `intervalMs`, `source`,
  /// `seeded`...), for diagnosis. Small scalars only; never sent to the LLM.
  final Map<String, Object?>? analyzer;

  /// Width / height of the picture these numbers were corrected for. Null on
  /// analyses made before 2026-12-29: their angles are skewed (a real 120° can
  /// read 94° in portrait).
  final double? aspectRatio;

  PoseSummary withAnalyzer(Map<String, Object?> analyzer) => PoseSummary(
    reps: reps,
    trackedPoint: trackedPoint,
    side: side,
    barLateralDriftTorso: barLateralDriftTorso,
    barVerticalTravelTorso: barVerticalTravelTorso,
    barPathFidelity: barPathFidelity,
    cameraView: cameraView,
    keyFrames: keyFrames,
    durationMs: durationMs,
    detectedFrames: detectedFrames,
    analyzer: analyzer,
    aspectRatio: aspectRatio,
  );

  factory PoseSummary.fromJson(Map<String, dynamic> json) => PoseSummary(
    reps: [
      for (final r in (json['reps'] as List? ?? const []))
        PoseRep.fromJson(r as Map<String, dynamic>),
    ],
    trackedPoint: json['trackedPoint'] as String? ?? 'hip',
    side: json['side'] as String?,
    barLateralDriftTorso: (json['barLateralDriftTorso'] as num?)?.toDouble(),
    barVerticalTravelTorso: (json['barVerticalTravelTorso'] as num?)
        ?.toDouble(),
    barPathFidelity: (json['barPathFidelity'] as num?)?.toDouble(),
    cameraView: json['cameraView'] as String?,
    keyFrames: [
      for (final k in (json['keyFrames'] as List? ?? const []))
        PoseKeyFrame.fromJson(k as Map<String, dynamic>),
    ],
    durationMs: (json['durationMs'] as num?)?.toInt() ?? 0,
    detectedFrames: (json['detectedFrames'] as num?)?.toInt() ?? 0,
    analyzer: (json['analyzer'] as Map?)?.cast<String, Object?>(),
    aspectRatio: (json['aspectRatio'] as num?)?.toDouble(),
  );

  Map<String, dynamic> toJson() => {
    'reps': [for (final r in reps) r.toJson()],
    'trackedPoint': trackedPoint,
    'side': ?side,
    'barLateralDriftTorso': ?barLateralDriftTorso,
    'barVerticalTravelTorso': ?barVerticalTravelTorso,
    'barPathFidelity': ?barPathFidelity,
    'cameraView': ?cameraView,
    'keyFrames': [for (final k in keyFrames) k.toJson()],
    'durationMs': durationMs,
    'detectedFrames': detectedFrames,
    'analyzer': ?analyzer,
    'aspectRatio': ?aspectRatio,
  };

  /// How much slower the last rep's upward half was than the first's (%), the
  /// classic velocity-loss fatigue marker. Null with fewer than 2 reps timed.
  double? get velocityLossPercent {
    if (wristNumbersUnreliable) return null;
    final speeds = [
      for (final r in reps)
        if (r.concentricMeanSpeed != null) r.concentricMeanSpeed!,
    ];
    if (speeds.length < 2 || speeds.first <= 0) return null;
    return ((speeds.first - speeds.last) / speeds.first * 100).clamp(
      -100.0,
      100.0,
    );
  }

  /// How much slower the last timed rep was than the fastest one (%): the
  /// velocity-based-training way of reading fatigue, robust to a slow first
  /// rep (grinding the setup, a late start of the recording). Null with fewer
  /// than 2 reps timed.
  double? get velocityLossFromBestPercent {
    if (wristNumbersUnreliable) return null;
    final speeds = [
      for (final r in reps)
        if (r.concentricMeanSpeed != null) r.concentricMeanSpeed!,
    ];
    if (speeds.length < 2) return null;
    final best = speeds.reduce(math.max);
    if (best <= 0) return null;
    return ((best - speeds.last) / best * 100).clamp(0.0, 100.0);
  }

  /// For each rep, how much slower it was than the fastest rep so far (%), 0
  /// for a rep that is the fastest yet; null for a rep whose speed wasn't
  /// measured. Same length as [reps].
  List<double?> get repVelocityLossPercents {
    double? best;
    return [
      for (final r in reps)
        if (r.concentricMeanSpeed case final v?)
          () {
            best = best == null ? v : math.max(best!, v);
            return best! <= 0
                ? null
                : ((best! - v) / best! * 100).clamp(0.0, 100.0);
          }()
        else
          null,
    ];
  }

  /// The metrics request body of the mcp video coach is refused above 12 000
  /// characters (`MAX_METRICS_JSON_LENGTH`, servers deployed before the
  /// timeline existed included); [toMetricsJson] stays under this.
  static const maxMetricsJsonLength = 11500;

  /// The numbers the coach prompt gets, with durations rounded, plus a
  /// timeline in seconds from the video start (`durationSeconds`, per rep
  /// `startSeconds` / `turnSeconds` / `endSeconds` / `stickingPointSeconds`)
  /// JpecTrainer uses to say where in the video a point shows.
  ///
  /// Never longer than [maxLength] characters of JSON: a long set first loses
  /// the timeline, then the lift [phases], then the detail of its middle reps
  /// (the first and last three are kept — that is where fatigue shows), then
  /// all rep detail.
  ///
  /// [phases] (snatch / C&J / squat / bench / deadlift, see [LiftPhases]) go
  /// in as `liftPhases`.
  Map<String, dynamic> toMetricsJson({
    int maxLength = maxMetricsJsonLength,
    LiftPhases? phases,
  }) {
    final phasesJson = phases == null || phases.isEmpty
        ? null
        : phases.toMetricsJson();
    bool fits(Map<String, dynamic> m) => jsonEncode(m).length <= maxLength;
    final full = {..._metricsJson(timeline: true), 'liftPhases': ?phasesJson};
    if (fits(full)) return full;
    final noTimeline = _metricsJson(timeline: false);
    if (phasesJson != null) {
      final withPhases = {...noTimeline, 'liftPhases': phasesJson};
      if (fits(withPhases)) return withPhases;
    }
    if (fits(noTimeline)) return noTimeline;
    const keep = 3;
    if (reps.length > keep * 2) {
      final edges = _metricsJson(
        timeline: false,
        repIndexes: [
          for (var i = 0; i < keep; i++) i,
          for (var i = reps.length - keep; i < reps.length; i++) i,
        ],
      )..['repsOmittedFromDetail'] = reps.length - keep * 2;
      if (fits(edges)) return edges;
    }
    return _metricsJson(timeline: false, repIndexes: const [])
      ..['repsOmittedFromDetail'] = reps.length;
  }

  Map<String, dynamic> _metricsJson({
    required bool timeline,
    List<int>? repIndexes,
  }) {
    final repLosses = repVelocityLossPercents;
    final noisy = wristNumbersUnreliable;
    double seconds(int ms) => (ms / 1000).roundTo(1);
    return {
      'repCount': reps.length,
      if (timeline && durationMs > 0) 'durationSeconds': seconds(durationMs),
      'trackedPoint': trackedPoint,
      'cameraSide': ?side,
      'barLateralDriftTorsoLengths': ?barLateralDriftTorso?.roundTo(2),
      'barVerticalTravelTorsoLengths': ?barVerticalTravelTorso?.roundTo(2),
      'cameraView': ?cameraView,
      if (isPoorTracking(barPathFidelity)) ...{
        'barPathTrackingFidelityPercent': (barPathFidelity! * 100).round(),
        'barPathNote':
            'The wrists were tracked too poorly on this video to measure the '
            'bar path${noisy ? ', bar speed, range of motion or tempo' : ''}. '
            'Do not report a fault about these from the keypoint numbers; tell '
            'the athlete in one sentence that tracking was too poor to judge '
            'them (filming side-on with the whole bar visible helps).',
      },
      'velocityLossPercentFirstToLastRep': ?velocityLossPercent?.roundTo(0),
      'velocityLossPercentFastestToLastRep': ?velocityLossFromBestPercent
          ?.roundTo(0),
      'reps': [
        for (final i in repIndexes ?? List.generate(reps.length, (i) => i))
          {
            'rep': i + 1,
            if (timeline && !noisy) ...{
              'startSeconds': seconds(reps[i].startMs),
              'turnSeconds': seconds(reps[i].turnMs),
              'endSeconds': seconds(reps[i].endMs),
              'stickingPointSeconds': ?(reps[i].stickingPointMs == null
                  ? null
                  : seconds(reps[i].stickingPointMs!)),
            },
            if (!noisy) ...{
              'firstPhaseSeconds': (reps[i].firstPhaseMs / 1000).roundTo(1),
              'pauseBetweenPhasesSeconds': ?(reps[i].turnPauseMs == null
                  ? null
                  : (reps[i].turnPauseMs! / 1000).roundTo(1)),
              'secondPhaseSeconds': (reps[i].secondPhaseMs / 1000).roundTo(1),
            },
            'anglesAtLowestPoint': ?reps[i].anglesAtLowest?.toJson(),
            'anglesAtHighestPoint': ?reps[i].anglesAtHighest?.toJson(),
            if (!noisy) ...{
              'upwardMeanSpeedTorsoLengthsPerSecond': ?reps[i]
                  .concentricMeanSpeed
                  ?.roundTo(2),
              'upwardPeakSpeedTorsoLengthsPerSecond': ?reps[i]
                  .concentricPeakSpeed
                  ?.roundTo(2),
              'upwardTravelTorsoLengths': ?reps[i].rangeOfMotionTorso?.roundTo(
                2,
              ),
              'velocityLossVsFastestRepSoFarPercent': ?repLosses[i]?.roundTo(0),
              'stickingPointHeightPercentOfUpwardTravel':
                  ?(reps[i].stickingPointHeight == null
                  ? null
                  : (reps[i].stickingPointHeight! * 100).roundTo(0)),
            },
            'hipBelowKneeTorsoLengthsAtLowestPoint': ?reps[i].hipBelowKneeTorso
                ?.roundTo(2),
            'kneeAngleLeftRightDifferenceDegrees': ?reps[i].kneeAsymmetryDeg
                ?.roundTo(1),
            'wristHeightDifferenceTorsoLengths': ?reps[i].barTiltTorso?.roundTo(
              2,
            ),
          },
      ],
    };
  }
}

extension on double {
  double roundTo(int digits) {
    final f = math.pow(10, digits).toDouble();
    return (this * f).roundToDouble() / f;
  }
}

/// A finished analysis, as stored on the server.
@immutable
class PoseAnalysis {
  const PoseAnalysis({
    required this.version,
    required this.sampleIntervalMs,
    required this.frames,
    required this.summary,
    this.coachReport,
    this.coachProvider,
    this.coachReportAt,
    this.coachAnnotations,
    this.coachCue,
  });

  /// Bump when the analysis algorithm changes so stale results can be
  /// recomputed ([isCurrent]).
  static const currentVersion = 2;

  final int version;
  final int sampleIntervalMs;
  final List<PoseFrame> frames;
  final PoseSummary summary;

  /// Last "JpecTrainer" answer, cached with the analysis.
  final String? coachReport;
  final String? coachProvider;
  final DateTime? coachReportAt;

  /// JpecTrainer's time-ranged annotations of [coachReport] (null: none, an
  /// older review, or a server that doesn't send them).
  final CoachAnnotations? coachAnnotations;

  /// JpecTrainer's one-line cue of [coachReport] (null: none given).
  final String? coachCue;

  bool get isCurrent => version == currentVersion;

  PoseAnalysis copyWith({
    String? coachReport,
    String? coachProvider,
    DateTime? coachReportAt,
  }) => PoseAnalysis(
    version: version,
    sampleIntervalMs: sampleIntervalMs,
    frames: frames,
    summary: summary,
    coachReport: coachReport ?? this.coachReport,
    coachProvider: coachProvider ?? this.coachProvider,
    coachReportAt: coachReportAt ?? this.coachReportAt,
    coachAnnotations: coachAnnotations,
    coachCue: coachCue,
  );

  /// The same keypoints with a new review: every review field is replaced, so
  /// a review without annotations doesn't keep the previous one's.
  PoseAnalysis withCoachReview({
    required String report,
    required String provider,
    required DateTime at,
    CoachAnnotations? annotations,
    String? cue,
  }) => PoseAnalysis(
    version: version,
    sampleIntervalMs: sampleIntervalMs,
    frames: frames,
    summary: summary,
    coachReport: report,
    coachProvider: provider,
    coachReportAt: at,
    coachAnnotations: annotations,
    coachCue: cue,
  );

  factory PoseAnalysis.fromJson(Map<String, dynamic> json) => PoseAnalysis(
    version: (json['version'] as num).toInt(),
    sampleIntervalMs: (json['sampleIntervalMs'] as num).toInt(),
    frames: [
      for (final f in (json['frames'] as List))
        PoseFrame.fromJson(f as Map<String, dynamic>),
    ],
    summary: PoseSummary.fromJson(json['summary'] as Map<String, dynamic>),
    coachReport: json['coachReport'] as String?,
    coachProvider: json['coachProvider'] as String?,
    coachReportAt: json['coachReportAt'] == null
        ? null
        : DateTime.parse(json['coachReportAt'] as String),
    coachAnnotations: CoachAnnotations.tryParse(json['coachAnnotations']),
    coachCue: json['coachCue'] as String?,
  );

  /// Body of `PUT /videos/:uuid/analysis` (the coach report is server-owned).
  Map<String, dynamic> toUploadJson() => {
    'version': version,
    'sampleIntervalMs': sampleIntervalMs,
    'frames': [for (final f in frames) f.toJson()],
    'summary': summary.toJson(),
  };
}
