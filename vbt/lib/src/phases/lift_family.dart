/// The core lifts whose phases are detected (see `etm/documentation/lift-technique.md`).
enum LiftFamily {
  snatch,
  clean,
  jerk,
  cleanAndJerk,
  squat,
  bench,
  deadlift;

  /// Snatch / clean / jerk: fast enough to need 60 fps to be studied.
  bool get isWeightlifting =>
      const {snatch, clean, jerk, cleanAndJerk}.contains(this);

  /// Phase keys in movement order, `<lift>.<phase>`. A clean & jerk is the clean's
  /// phases then the jerk's. Stable: stored in labels and sent to JpecTrainer.
  List<String> get phaseKeys => switch (this) {
    snatch => _pull('snatch'),
    clean => _pull('clean'),
    jerk => _jerk,
    cleanAndJerk => [..._pull('clean'), ..._jerk],
    squat => const [
      'squat.descent',
      'squat.bottom',
      'squat.ascent',
      'squat.lockout',
    ],
    bench => const [
      'bench.descent',
      'bench.touch',
      'bench.press',
      'bench.lockout',
    ],
    deadlift => const [
      'deadlift.setup',
      'deadlift.floor_to_knee',
      'deadlift.knee_to_lockout',
      'deadlift.lockout',
      'deadlift.lowering',
    ],
  };

  static List<String> _pull(String lift) => [
    for (final p in const [
      'setup',
      'first_pull',
      'transition',
      'second_pull',
      'turnover',
      'catch',
      'recovery',
    ])
      '$lift.$p',
  ];

  static const _jerk = [
    'jerk.dip',
    'jerk.drive',
    'jerk.drop_under',
    'jerk.catch',
    'jerk.recovery',
  ];

  /// Every phase key of every lift (the API's allow-list mirrors this).
  static Set<String> get allPhaseKeys => {
    for (final l in values) ...l.phaseKeys,
  };
}

// Movements that share a name with a core lift but not its phases (pulls,
// balances, one-leg or stiff-leg work).
final _excluded = RegExp(
  r'pull|tirage|balance|tall|grip deadlift|pistol|fente|lunge|split squat|'
  r'bulgar|hack|sissy|romanian|roumain|rdl|stiff|jambes tendues|rumuńsk|'
  r'push press',
  caseSensitive: false,
);

final _patterns = <(LiftFamily, RegExp)>[
  (
    LiftFamily.cleanAndJerk,
    RegExp(
      r'clean\s*(and|&|et|\+)\s*jerk|[ée]paul[ée][\s-]*jet[ée]|podrzut',
      caseSensitive: false,
    ),
  ),
  (
    LiftFamily.snatch,
    RegExp(r'snatch|arrach[ée]|rwanie', caseSensitive: false),
  ),
  (
    LiftFamily.clean,
    RegExp(r'clean|[ée]paul[ée]|zarzut', caseSensitive: false),
  ),
  (LiftFamily.jerk, RegExp(r'jerk|jet[ée]', caseSensitive: false)),
  (
    LiftFamily.deadlift,
    RegExp(r'deadlift|soulev[ée] de terre|martwy', caseSensitive: false),
  ),
  (
    LiftFamily.bench,
    RegExp(r'bench|couch[ée]|wyciskanie', caseSensitive: false),
  ),
  (LiftFamily.squat, RegExp(r'squat|przysiad', caseSensitive: false)),
];

/// The core lift of an exercise name (en/fr/pl), or null when it isn't one.
LiftFamily? liftFamilyOf(String? exerciseName) {
  if (exerciseName == null || _excluded.hasMatch(exerciseName)) return null;
  for (final (family, pattern) in _patterns) {
    if (pattern.hasMatch(exerciseName)) return family;
  }
  return null;
}
