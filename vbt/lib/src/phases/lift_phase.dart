import 'package:meta/meta.dart';

import 'lift_family.dart';

/// One phase of one rep, by video position.
@immutable
class LiftPhase {
  const LiftPhase({
    required this.key,
    required this.startMs,
    required this.endMs,
    this.confidence = 1,
  });

  /// `<lift>.<phase>`, one of [LiftFamily.phaseKeys].
  final String key;
  final int startMs;
  final int endMs;

  /// 0..1: how much the detector trusts this boundary (few samples in the
  /// phase, joints barely seen → low). 1 for a human correction.
  final double confidence;

  int get durationMs => endMs - startMs;

  /// The phase name without its lift (`second_pull`).
  String get name => key.substring(key.indexOf('.') + 1);

  LiftPhase copyWith({int? startMs, int? endMs, double? confidence}) =>
      LiftPhase(
        key: key,
        startMs: startMs ?? this.startMs,
        endMs: endMs ?? this.endMs,
        confidence: confidence ?? this.confidence,
      );

  factory LiftPhase.fromJson(Map<String, dynamic> json) => LiftPhase(
    key: json['key'] as String,
    startMs: (json['startMs'] as num).toInt(),
    endMs: (json['endMs'] as num).toInt(),
    confidence: (json['confidence'] as num?)?.toDouble() ?? 1,
  );

  Map<String, dynamic> toJson() => {
    'key': key,
    'startMs': startMs,
    'endMs': endMs,
    'confidence': confidence,
  };

  @override
  bool operator ==(Object other) =>
      other is LiftPhase &&
      other.key == key &&
      other.startMs == startMs &&
      other.endMs == endMs &&
      other.confidence == confidence;

  @override
  int get hashCode => Object.hash(key, startMs, endMs, confidence);
}

/// The phases of every rep of a set, and which detector produced them — the
/// contract a future learned model must keep (see lift-technique.md).
@immutable
class LiftPhases {
  const LiftPhases({
    required this.detector,
    required this.lift,
    required this.reps,
  });

  /// `rules-v1`, later e.g. `etm-phase-net-v1`. Stored with every human
  /// correction so detector error can be measured per version.
  final String detector;
  final LiftFamily lift;

  /// Per rep, its phases in movement order. A phase the detector could not
  /// place is absent (a hang snatch has no `first_pull`).
  final List<List<LiftPhase>> reps;

  bool get isEmpty => reps.every((r) => r.isEmpty);

  Iterable<LiftPhase> get all => reps.expand((r) => r);

  /// The phase playing at [tMs], if any.
  LiftPhase? at(int tMs) {
    for (final p in all) {
      if (tMs >= p.startMs && tMs < p.endMs) return p;
    }
    return null;
  }

  /// [corrections] (human-set ranges) replace the detected phase of the same key
  /// they overlap most; a correction overlapping none is added to the closest rep.
  LiftPhases withCorrections(List<LiftPhase> corrections) {
    if (corrections.isEmpty) return this;
    final out = [
      for (final r in reps) [...r],
    ];
    for (final c in corrections) {
      var bestRep = -1, bestIdx = -1, bestOverlap = 0;
      for (var r = 0; r < out.length; r++) {
        for (var i = 0; i < out[r].length; i++) {
          final p = out[r][i];
          if (p.key != c.key) continue;
          final overlap =
              (c.endMs < p.endMs ? c.endMs : p.endMs) -
              (c.startMs > p.startMs ? c.startMs : p.startMs);
          if (overlap > bestOverlap) {
            bestOverlap = overlap;
            bestRep = r;
            bestIdx = i;
          }
        }
      }
      if (bestRep >= 0) {
        out[bestRep][bestIdx] = c;
      } else {
        final r = _closestRep(out, c.startMs);
        if (r == null) {
          out.add([c]);
        } else {
          out[r]
            ..add(c)
            ..sort((a, b) => a.startMs.compareTo(b.startMs));
        }
      }
    }
    return LiftPhases(detector: detector, lift: lift, reps: out);
  }

  static int? _closestRep(List<List<LiftPhase>> reps, int tMs) {
    int? best;
    var bestGap = 1 << 30;
    for (var r = 0; r < reps.length; r++) {
      if (reps[r].isEmpty) continue;
      final s = reps[r].first.startMs, e = reps[r].last.endMs;
      final gap = tMs < s ? s - tMs : (tMs > e ? tMs - e : 0);
      if (gap < bestGap) {
        bestGap = gap;
        best = r;
      }
    }
    return best;
  }

  factory LiftPhases.fromJson(Map<String, dynamic> json) => LiftPhases(
    detector: json['detector'] as String,
    lift: LiftFamily.values.byName(json['lift'] as String),
    reps: [
      for (final r in (json['reps'] as List? ?? const []))
        [
          for (final p in r as List)
            LiftPhase.fromJson(p as Map<String, dynamic>),
        ],
    ],
  );

  Map<String, dynamic> toJson() => {
    'detector': detector,
    'lift': lift.name,
    'reps': [
      for (final r in reps) [for (final p in r) p.toJson()],
    ],
  };

  /// What JpecTrainer gets, per rep: phase name, start and duration in seconds.
  /// Compact on purpose (the metrics body is capped, see PoseSummary).
  Map<String, dynamic> toMetricsJson() {
    double s(int ms) => (ms / 100).roundToDouble() / 10;
    return {
      'lift': lift.name,
      'detector': detector,
      'reps': [
        for (final r in reps)
          [
            for (final p in r)
              {
                'phase': p.name,
                'startSeconds': s(p.startMs),
                'seconds': s(p.durationMs),
                if (p.confidence < 0.5) 'lowConfidence': true,
              },
          ],
      ],
    };
  }
}
