import 'package:meta/meta.dart';

/// The lifts the live coach knows (v1, 2026-11-21).
enum LiveLift {
  squat,
  deadlift,
  bench;

  static LiveLift? tryParse(String? v) =>
      LiveLift.values.where((l) => l.name == v).firstOrNull;
}

/// Where the phone must stand for a rule to make sense. `side` also accepts a
/// 3/4 (oblique) view; `front` needs the athlete facing the camera.
enum LiveView {
  side,
  front;

  static LiveView? tryParse(String? v) =>
      LiveView.values.where((l) => l.name == v).firstOrNull;
}

/// When a rule is evaluated. The rep tracker emits `bottom` once the athlete
/// has clearly started back up (so the cue lands during the concentric) and
/// `top` once the rep is finished (the cue is for the next rep).
enum LivePhase {
  eccentric,
  bottom,
  concentric,
  top;

  static LivePhase? tryParse(String? v) =>
      LivePhase.values.where((l) => l.name == v).firstOrNull;
}

enum LiveAggregate {
  min,
  max;

  static LiveAggregate? tryParse(String? v) =>
      LiveAggregate.values.where((l) => l.name == v).firstOrNull;
}

/// The rule describes the *fault*: it fires when `value <comparator> threshold`.
enum LiveComparator {
  lt,
  gt;

  static LiveComparator? tryParse(String? v) =>
      LiveComparator.values.where((l) => l.name == v).firstOrNull;

  bool test(double value, double threshold) =>
      this == lt ? value < threshold : value > threshold;
}

/// The measures a rule can read. Units: degrees for angles, torso lengths
/// (shoulder→hip) for distances, a plain ratio otherwise. A new metric needs an
/// app release; thresholds, phases and sentences don't (rules come from the API).
enum LiveMetric {
  /// hip–knee–ankle, 180 = straight leg.
  kneeAngle,

  /// shoulder–hip–knee, 180 = standing tall.
  hipAngle,

  /// shoulder–elbow–wrist, 180 = arm locked.
  elbowAngle,

  /// Torso from vertical, 0 = upright.
  torsoLean,

  /// Hip below the knee (torso lengths, > 0 = hip lower: below parallel).
  hipBelowKnee,

  /// hip–shoulder–ear, ~170+ = head in line with the torso. Experimental:
  /// MoveNet's ear is the least stable joint.
  neckAngle,

  /// Knee distance / ankle distance (front view), < 1 = knees inside the feet.
  kneeWidthRatio,

  /// Hip midpoint off the ankle midpoint (front view, torso lengths, absolute).
  lateralShift,

  /// Torso lean gained in the first 40 % of the concentric (degrees): hips
  /// shooting up / chest dropping. Rep-level, read in the `concentric` phase.
  earlyLeanGain,

  /// This rep's range of motion / the median of the previous reps (`top`
  /// phase, from the 3rd rep): < 1 = a short rep.
  romRatio;

  static LiveMetric? tryParse(String? v) =>
      LiveMetric.values.where((l) => l.name == v).firstOrNull;

  bool get isRepLevel => this == earlyLeanGain || this == romRatio;
}

/// One admin-tunable correction (`LiveCueRule` table, or the bundled defaults).
@immutable
class LiveCueRule {
  const LiveCueRule({
    required this.id,
    required this.lift,
    required this.view,
    required this.metric,
    required this.phase,
    required this.aggregate,
    required this.comparator,
    required this.threshold,
    required this.messageEn,
    required this.messageFr,
    this.messagePl,
    this.faultKey,
    this.minReps = 1,
    this.cooldownMs = 6000,
    this.priority = 0,
    this.experimental = false,
    this.exerciseReferenceId,
  });

  /// Server id (negative for the bundled defaults, never sent as a FK).
  final int id;
  final LiveLift lift;
  final LiveView view;
  final LiveMetric metric;
  final LivePhase phase;
  final LiveAggregate aggregate;
  final LiveComparator comparator;
  final double threshold;
  final String messageEn;
  final String messageFr;
  final String? messagePl;

  /// `techniqueFaults.ts` key, for stats and JpecTrainer cross-checks.
  final String? faultKey;

  /// Consecutive faulty reps before the cue is said.
  final int minReps;

  /// The same rule is not repeated within this window.
  final int cooldownMs;

  /// Higher wins when several rules fault on the same evaluation.
  final int priority;

  /// Shadow mode: measured on every rep (for the auto-tuner) but never said.
  /// New rules start here; the server's tuner promotes them once their
  /// threshold agrees with the feedback (`liveCoachingTuner.ts`).
  final bool experimental;

  /// Restricts the rule to one exercise (else every exercise of [lift]).
  final int? exerciseReferenceId;

  String messageFor(String languageCode) => switch (languageCode) {
    'fr' => messageFr,
    'pl' => messagePl ?? messageEn,
    _ => messageEn,
  };

  bool faults(double value) => comparator.test(value, threshold);

  /// Null when a field is unknown to this app version (a newer metric/phase):
  /// that rule is skipped, the others still work.
  static LiveCueRule? tryFromJson(Map<String, dynamic> json) {
    final lift = LiveLift.tryParse(json['lift'] as String?);
    final view = LiveView.tryParse(json['view'] as String?);
    final metric = LiveMetric.tryParse(json['metric'] as String?);
    final phase = LivePhase.tryParse(json['phase'] as String?);
    final aggregate = LiveAggregate.tryParse(json['aggregate'] as String?);
    final comparator = LiveComparator.tryParse(json['comparator'] as String?);
    final threshold = (json['threshold'] as num?)?.toDouble();
    final id = (json['id'] as num?)?.toInt();
    final en = json['messageEn'] as String?;
    final fr = json['messageFr'] as String?;
    if (lift == null ||
        view == null ||
        metric == null ||
        phase == null ||
        aggregate == null ||
        comparator == null ||
        threshold == null ||
        id == null ||
        en == null ||
        fr == null) {
      return null;
    }
    return LiveCueRule(
      id: id,
      lift: lift,
      view: view,
      metric: metric,
      phase: phase,
      aggregate: aggregate,
      comparator: comparator,
      threshold: threshold,
      messageEn: en,
      messageFr: fr,
      messagePl: json['messagePl'] as String?,
      faultKey: json['faultKey'] as String?,
      minReps: (json['minReps'] as num?)?.toInt() ?? 1,
      cooldownMs: (json['cooldownMs'] as num?)?.toInt() ?? 6000,
      priority: (json['priority'] as num?)?.toInt() ?? 0,
      experimental: json['experimental'] as bool? ?? false,
      exerciseReferenceId: (json['exerciseReferenceId'] as num?)?.toInt(),
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'lift': lift.name,
    'view': view.name,
    'metric': metric.name,
    'phase': phase.name,
    'aggregate': aggregate.name,
    'comparator': comparator.name,
    'threshold': threshold,
    'messageEn': messageEn,
    'messageFr': messageFr,
    'messagePl': ?messagePl,
    'faultKey': ?faultKey,
    'minReps': minReps,
    'cooldownMs': cooldownMs,
    'priority': priority,
    'experimental': experimental,
    'exerciseReferenceId': ?exerciseReferenceId,
  };
}

/// The rules the app runs with, and the version they came with (sent back on
/// each session so feedback is tied to the thresholds that produced it).
@immutable
class LiveCueRuleSet {
  const LiveCueRuleSet({required this.version, required this.rules});

  final String version;
  final List<LiveCueRule> rules;

  static const empty = LiveCueRuleSet(version: 'none', rules: []);

  factory LiveCueRuleSet.fromJson(Map<String, dynamic> json) => LiveCueRuleSet(
    version: json['version']?.toString() ?? 'unknown',
    rules: [
      for (final r in (json['rules'] as List? ?? const []))
        if (r is Map) ?LiveCueRule.tryFromJson(Map<String, dynamic>.from(r)),
    ],
  );

  Map<String, dynamic> toJson() => {
    'version': version,
    'rules': [for (final r in rules) r.toJson()],
  };

  /// Rules of [lift]: the exercise-specific ones of [exerciseReferenceId] plus
  /// the generic ones.
  List<LiveCueRule> forLift(LiveLift lift, {int? exerciseReferenceId}) => [
    for (final r in rules)
      if (r.lift == lift &&
          (r.exerciseReferenceId == null ||
              r.exerciseReferenceId == exerciseReferenceId))
        r,
  ];

  /// The views [lift] can be coached from, side first.
  List<LiveView> viewsFor(LiveLift lift, {int? exerciseReferenceId}) {
    final views = {
      for (final r in forLift(lift, exerciseReferenceId: exerciseReferenceId))
        r.view,
    };
    return [
      for (final v in LiveView.values)
        if (views.contains(v)) v,
    ];
  }
}
