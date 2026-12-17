import 'dart:math' as math;

import 'pose_analysis.dart';
import 'package:collection/collection.dart';
import 'package:meta/meta.dart';

/// A joint an annotation overlay is drawn on. The server names the side-less
/// joint; the app draws it on the side the camera sees best (or the item's
/// [CoachAnnotation.side]).
enum CoachJoint {
  nose(PoseLandmarkIndex.nose, PoseLandmarkIndex.nose),
  shoulder(PoseLandmarkIndex.leftShoulder, PoseLandmarkIndex.rightShoulder),
  elbow(PoseLandmarkIndex.leftElbow, PoseLandmarkIndex.rightElbow),
  wrist(PoseLandmarkIndex.leftWrist, PoseLandmarkIndex.rightWrist),
  hip(PoseLandmarkIndex.leftHip, PoseLandmarkIndex.rightHip),
  knee(PoseLandmarkIndex.leftKnee, PoseLandmarkIndex.rightKnee),
  ankle(PoseLandmarkIndex.leftAnkle, PoseLandmarkIndex.rightAnkle);

  const CoachJoint(this.left, this.right);
  final int left;
  final int right;

  int landmark({required bool rightSide}) => rightSide ? right : left;

  static CoachJoint? tryParse(Object? raw) {
    if (raw is! String) return null;
    final name = raw.trim().toLowerCase();
    for (final j in values) {
      if (j.name == name) return j;
    }
    return null;
  }
}

enum CoachOverlayType { segment, angle, vertical, horizontal, barPath }

/// A line JpecTrainer asked to draw over the player for an annotation, on the
/// athlete's own joints (never pixel coordinates).
@immutable
class CoachOverlay {
  const CoachOverlay(this.type, [this.joints = const []]);

  final CoachOverlayType type;

  /// segment: 2, angle: 3 (the angle is at the middle one), vertical /
  /// horizontal: 1, barPath: none.
  final List<CoachJoint> joints;

  static CoachOverlay? tryParse(Object? raw) {
    if (raw is! Map) return null;
    final type = switch (raw['type']) {
      'segment' => CoachOverlayType.segment,
      'angle' => CoachOverlayType.angle,
      'vertical' => CoachOverlayType.vertical,
      'horizontal' => CoachOverlayType.horizontal,
      'barPath' => CoachOverlayType.barPath,
      _ => null,
    };
    if (type == null) return null;
    final wanted = switch (type) {
      CoachOverlayType.segment => 2,
      CoachOverlayType.angle => 3,
      CoachOverlayType.vertical || CoachOverlayType.horizontal => 1,
      CoachOverlayType.barPath => 0,
    };
    final rawJoints = wanted == 1
        ? [raw['joint']]
        : (raw['joints'] is List ? raw['joints'] as List : const []);
    final joints = [for (final j in rawJoints) CoachJoint.tryParse(j)];
    if (joints.length != wanted || joints.contains(null)) return null;
    return CoachOverlay(type, joints.cast<CoachJoint>());
  }

  @override
  bool operator ==(Object other) =>
      other is CoachOverlay &&
      other.type == type &&
      const ListEquality<Object?>().equals(other.joints, joints);

  @override
  int get hashCode => Object.hash(type, Object.hashAll(joints));
}

/// One moment JpecTrainer points at: "not enough leg drive, rep 3", with
/// optional lines to draw over it. See the server's
/// `packages/database/src/videoCoachAnnotations.ts` for the wire shape.
@immutable
class CoachAnnotation {
  const CoachAnnotation({
    required this.label,
    this.detail,
    this.importance = 'medium',
    this.certainty = 0,
    this.findingKey,
    this.rep,
    this.phase,
    this.fromMs,
    this.toMs,
    this.side,
    this.overlays = const [],
  });

  /// A range is never shorter than this (a single instant can't be seen).
  static const minRangeMs = 600;

  /// How far around the lowest / highest point a `bottom` / `top` moment goes.
  static const turnHalfWidthMs = 350;

  final String label;
  final String? detail;

  /// `high` / `medium` / `low`.
  final String importance;
  final int certainty;
  final String? findingKey;

  /// 1-based rep, null = the whole set or an explicit range only.
  final int? rep;

  /// `eccentric` / `bottom` / `concentric` / `top` / `whole`.
  final String? phase;
  final int? fromMs;
  final int? toMs;

  /// `left` / `right`: which side to draw on, null = the side the camera sees.
  final String? side;
  final List<CoachOverlay> overlays;

  bool get isHigh => importance == 'high';

  static CoachAnnotation? tryParse(Object? raw) {
    if (raw is! Map) return null;
    final label = raw['label'];
    if (label is! String || label.trim().isEmpty) return null;
    int? ms(Object? s) => s is num ? (s * 1000).round() : null;
    final from = ms(raw['fromS']);
    final to = ms(raw['toS']);
    final hasRange = from != null && to != null;
    final overlays = raw['overlays'] is List
        ? [for (final o in raw['overlays'] as List) ?CoachOverlay.tryParse(o)]
        : const <CoachOverlay>[];
    return CoachAnnotation(
      label: label.trim(),
      detail: raw['detail'] is String && (raw['detail'] as String).isNotEmpty
          ? raw['detail'] as String
          : null,
      importance: switch (raw['importance']) {
        'high' || 'medium' || 'low' => raw['importance'] as String,
        _ => 'medium',
      },
      certainty: raw['certainty'] is num
          ? (raw['certainty'] as num).round().clamp(0, 100)
          : 0,
      findingKey: raw['findingKey'] is String
          ? raw['findingKey'] as String
          : null,
      rep: raw['rep'] is num ? (raw['rep'] as num).round() : null,
      phase: raw['phase'] is String ? raw['phase'] as String : null,
      fromMs: hasRange ? math.min(from, to) : null,
      toMs: hasRange ? math.max(from, to) : null,
      side: raw['side'] == 'left' || raw['side'] == 'right'
          ? raw['side'] as String
          : null,
      overlays: overlays,
    );
  }

  /// Where this annotation is in the video, from its explicit range or else
  /// from its rep + phase in [summary] (the analysis the review was made on).
  /// Null when it points at nothing that exists (a rep the analysis doesn't
  /// have). Never shorter than [minRangeMs], never outside the video.
  ({int fromMs, int toMs})? rangeIn(PoseSummary summary) {
    final duration = summary.durationMs > 0 ? summary.durationMs : null;
    ({int fromMs, int toMs}) widened(int a, int b) {
      var from = math.min(a, b), to = math.max(a, b);
      if (to - from < minRangeMs) {
        final mid = (from + to) ~/ 2;
        from = mid - minRangeMs ~/ 2;
        to = mid + minRangeMs ~/ 2;
      }
      from = math.max(0, from);
      if (duration != null) to = math.min(duration, to);
      return (fromMs: from, toMs: math.max(from, to));
    }

    if (fromMs != null && toMs != null) return widened(fromMs!, toMs!);
    final reps = summary.reps;
    final r = rep;
    if (r == null) {
      if (reps.isNotEmpty) return widened(reps.first.startMs, reps.last.endMs);
      return duration == null ? null : (fromMs: 0, toMs: duration);
    }
    if (r < 1 || r > reps.length) return null;
    final rp = reps[r - 1];
    // Which half is the lowering one: the reversal is the bottom when it is
    // closer to the lowest point than to the highest (squat, bench), else the
    // rep starts at the bottom (deadlift, curl) and lifts first.
    final turnIsBottom =
        (rp.lowestMs - rp.turnMs).abs() <= (rp.highestMs - rp.turnMs).abs();
    final first = (rp.startMs, rp.turnMs), second = (rp.turnMs, rp.endMs);
    final (a, b) = switch (phase) {
      'eccentric' => turnIsBottom ? first : second,
      'concentric' => turnIsBottom ? second : first,
      'bottom' => (
        rp.lowestMs - turnHalfWidthMs,
        rp.lowestMs + turnHalfWidthMs,
      ),
      'top' => (rp.highestMs - turnHalfWidthMs, rp.highestMs + turnHalfWidthMs),
      _ => (rp.startMs, rp.endMs),
    };
    return widened(a, b);
  }

  @override
  bool operator ==(Object other) =>
      other is CoachAnnotation &&
      other.label == label &&
      other.detail == detail &&
      other.importance == importance &&
      other.certainty == certainty &&
      other.findingKey == findingKey &&
      other.rep == rep &&
      other.phase == phase &&
      other.fromMs == fromMs &&
      other.toMs == toMs &&
      other.side == side &&
      const ListEquality<Object?>().equals(other.overlays, overlays);

  @override
  int get hashCode => Object.hash(
    label,
    detail,
    importance,
    certainty,
    findingKey,
    rep,
    phase,
    fromMs,
    toMs,
    side,
    Object.hashAll(overlays),
  );
}

/// JpecTrainer's annotations of a review, plus the server's parsing
/// diagnostics (kept raw: only shown in the analysis details, for debugging).
@immutable
class CoachAnnotations {
  const CoachAnnotations({
    required this.version,
    required this.items,
    this.diagnostics = const {},
    this.skippedOnDevice = 0,
  });

  final int version;
  final List<CoachAnnotation> items;
  final Map<String, Object?> diagnostics;

  /// Items the server kept but this app could not read (newer format): shown
  /// in the details and reported, never an error for the user.
  final int skippedOnDevice;

  bool get isEmpty => items.isEmpty;

  /// Null for anything that isn't an annotations object (missing, older
  /// server, junk). Unreadable items are skipped and counted.
  static CoachAnnotations? tryParse(Object? raw) {
    if (raw is! Map) return null;
    final list = raw['items'];
    if (list is! List) return null;
    final items = <CoachAnnotation>[];
    var skipped = 0;
    for (final i in list) {
      final parsed = CoachAnnotation.tryParse(i);
      if (parsed == null) {
        skipped++;
      } else {
        items.add(parsed);
      }
    }
    return CoachAnnotations(
      version: raw['version'] is num ? (raw['version'] as num).toInt() : 0,
      items: items,
      diagnostics: raw['diagnostics'] is Map
          ? (raw['diagnostics'] as Map).cast<String, Object?>()
          : const {},
      skippedOnDevice: skipped,
    );
  }

  /// Number of items / overlays the server dropped or trimmed (diagnostics).
  int get serverDropped => switch (diagnostics['dropped']) {
    final List l => l.length,
    _ => 0,
  };
  int get serverAdjusted => switch (diagnostics['adjusted']) {
    final List l => l.length,
    _ => 0,
  };
  String? get parseError => diagnostics['parseError'] as String?;

  @override
  bool operator ==(Object other) =>
      other is CoachAnnotations &&
      other.version == version &&
      const ListEquality<Object?>().equals(other.items, items) &&
      const MapEquality<Object?, Object?>().equals(other.diagnostics, diagnostics) &&
      other.skippedOnDevice == skippedOnDevice;

  @override
  int get hashCode => Object.hash(
    version,
    Object.hashAll(items),
    diagnostics.length,
    skippedOnDevice,
  );
}
