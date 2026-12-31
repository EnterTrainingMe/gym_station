import 'dart:math' as math;

import '../pose/pose_analysis.dart';
import 'package:meta/meta.dart';

import 'live_cue_rule.dart';
import 'live_pose_features.dart';
import 'live_rep_tracker.dart';

/// Camera angle seen in the first seconds (shoulder width / torso).
enum LiveDetectedView { side, oblique, front }

/// What the engine tells the recording screen.
sealed class LiveCoachSignal {
  const LiveCoachSignal();
}

/// A correction to say now.
class LiveCueSignal extends LiveCoachSignal {
  const LiveCueSignal(this.cue);
  final LiveCueFired cue;
}

/// The camera angle is known: [supported] false = no rule can run from it
/// ([expected] lists the views that work for this lift).
class LiveViewSignal extends LiveCoachSignal {
  const LiveViewSignal({
    required this.detected,
    required this.supported,
    required this.expected,
  });
  final LiveDetectedView detected;
  final bool supported;
  final List<LiveView> expected;
}

/// The feet are out of frame (squat/deadlift rules need the whole body).
class LiveFramingSignal extends LiveCoachSignal {
  const LiveFramingSignal();
}

/// The athlete is set in the start position and still: the coach starts
/// watching (nothing before this is judged: walking back from the phone,
/// lying down, unracking).
class LiveArmedSignal extends LiveCoachSignal {
  const LiveArmedSignal(this.tMs);
  final int tMs;
}

/// A rep was counted.
class LiveRepSignal extends LiveCoachSignal {
  const LiveRepSignal(this.rep);
  final int rep;
}

@immutable
class LiveCueFired {
  const LiveCueFired({
    required this.rule,
    required this.tMs,
    required this.rep,
    required this.measured,
  });

  final LiveCueRule rule;

  /// Recording time the cue was decided (ms since the live track started).
  final int tMs;
  final int rep;
  final double measured;
}

/// One rule's measure on one rep, kept for threshold tuning (sent with the
/// session even when the rule didn't fire).
@immutable
class LiveRuleMeasure {
  const LiveRuleMeasure({
    required this.ruleId,
    required this.rep,
    required this.value,
    required this.faulted,
  });
  final int ruleId;
  final int rep;
  final double value;
  final bool faulted;

  Map<String, dynamic> toJson() => {
    'ruleId': ruleId,
    'rep': rep,
    'value': (value * 1000).roundToDouble() / 1000,
    'faulted': faulted,
  };
}

/// Pure, synchronous live coach: frames in, [LiveCoachSignal]s out. No camera,
/// no audio, no clock of its own (times come from the frames), so it replays
/// exactly the same on a recorded track in tests.
///
/// Nothing is judged before the athlete is **armed**: in the lift's start
/// posture and still for [settleMs] (see [_settled]). The view is probed and
/// reps are counted from there.
///
/// Experimental rules run in **shadow**: measured on every rep (the auto-tuner
/// calibrates them on those measures) but never said.
///
/// Per frame: features → rep tracker. On each rep event, the rules of that
/// phase are measured on a window of buffered features; a faulty rule becomes
/// a cue if it faulted on [LiveCueRule.minReps] reps in a row, is out of its
/// cooldown, and no other cue was said for this rep or in the last
/// [minGapMs]. The highest priority wins.
class LiveCoachEngine {
  LiveCoachEngine({
    required this.lift,
    required List<LiveCueRule> rules,
    double aspectRatio = 1,
    this.viewProbeFrames = 15,
    this.minGapMs = 2500,
    this.settleMs = 1200,
    this.stillTolerance = 0.15,
    bool armAtStart = false,
    this.onDebug,
  }) : _armNext = armAtStart,
       _extractor = LivePoseFeatureExtractor(aspectRatio: aspectRatio),
       _rules = [
         for (final r in rules)
           if (r.lift == lift) r,
       ],
       _tracker = _newTracker(lift);

  static LiveRepTracker _newTracker(LiveLift lift) =>
      LiveRepTracker(initialDelta: lift == LiveLift.squat ? 0.25 : 0.2);

  /// Why the engine did what it did (armed, rep refused, cue held back...),
  /// for the debug trail of a real set. `f` = frame time.
  void Function(String event, Map<String, Object?> data)? onDebug;

  void _debug(String event, int tMs, [Map<String, Object?> data = const {}]) =>
      onDebug?.call(event, {'f': tMs, ...data});

  static double? _r(double? v) =>
      v == null ? null : (v * 1000).roundToDouble() / 1000;

  final LiveLift lift;
  final List<LiveCueRule> _rules;
  List<LiveCueRule> get rules => _rules;
  final int viewProbeFrames;
  final int minGapMs;

  /// How long the athlete must hold the start posture, still, to arm.
  final int settleMs;

  /// Max standard deviation of the torso midpoint (torso lengths) over
  /// [settleMs] to count as still. Calibrated on user 1's prod tracks
  /// (2026-11-28): lying on the bench ≈ 0.02-0.07, walking in ≫ 0.3.
  final double stillTolerance;

  final LivePoseFeatureExtractor _extractor;
  LiveRepTracker _tracker;
  final _buffer = <LivePoseFeatures>[];
  final _widths = <double>[];
  int _probed = 0;
  int _anklesSeen = 0;
  bool _framingWarned = false;

  int? _armedAtMs;

  /// Arm on the next frame whatever the posture: the athlete said where the
  /// set starts (voice word, or the end of the countdown).
  bool _armNext;
  final _roms = <double>[];

  /// The reps that look alike (the set's own pattern, see [_acceptRep]).
  final _kept = <_RepRecord>[];
  bool _patternLocked = false;

  LiveDetectedView? _view;
  List<LiveCueRule> _active = const [];

  final _streak = <int, int>{};
  final _lastFired = <int, int>{};
  int? _lastCueMs;
  int _lastCueRep = 0;

  final measures = <LiveRuleMeasure>[];
  final cues = <LiveCueFired>[];

  /// Each finished rep's span in recording time, so a label put on the video
  /// later lands on the right rep (server tuner, per rep).
  final repTimes = <({int rep, int startMs, int endMs})>[];

  LiveDetectedView? get detectedView => _view;

  /// Frame time the coach armed at (null = never: nothing was judged).
  int? get armedAtMs => _armedAtMs;

  /// The rep phase now (`ready`, `down`, `up`, `top`), for the station's screen.
  String get phase => _tracker.phase;

  /// Reps that fit the set's pattern (setup movements don't count).
  int get reps => _kept.length;

  /// Two alike reps were seen: the set is under way.
  bool get setUnderWay => _patternLocked;
  List<LiveView> get supportedViews => [
    for (final v in LiveView.values)
      if (_rules.any((r) => r.view == v)) v,
  ];

  List<LiveCoachSignal> addFrame(PoseFrame frame) {
    final f = _extractor.extract(frame);
    if (f == null) return const [];
    _buffer.add(f);
    // ~8 s of history at 10 Hz covers the slowest rep.
    if (_buffer.length > 90) _buffer.removeAt(0);

    final out = <LiveCoachSignal>[];
    if (!_waiting && _stillSettingUp(f)) {
      _waiting = true;
      _extractor.release();
      // Measured with the old yardstick: stillness starts over.
      _buffer.clear();
      return out;
    }
    if (_waiting) {
      if (!_armNext && !_settled(f)) return out;
      _forgetSetup();
      _waiting = false;
      _armedByAthlete = _armNext;
      _armNext = false;
      _armedAtMs = f.tMs;
      _extractor.hold();
      _armedSize = _extractor.recentSize;
      _armedX = f.centerX;
      _movedSinceMs = null;
      _debug('armed', f.tMs, {
        'by': _armedByAthlete ? 'athlete' : 'posture',
        'size': _r(_armedSize),
        'x': _r(_armedX),
        'lean': _r(f.values[LiveMetric.torsoLean]),
      });
      out.add(LiveArmedSignal(f.tMs));
    }
    if (_view == null) _probeView(f, out);

    final raw = lift == LiveLift.bench ? f.wristHeight : f.hipHeight;
    for (final e in _tracker.add(f.tMs, _despike(raw))) {
      if (e.type == LiveRepEventType.top) {
        if (!_acceptRep(e)) {
          // Doesn't look like the set's reps (re-racking, a step, a bounce).
          measures.removeWhere((m) => m.rep == e.rep);
          continue;
        }
        out.add(LiveRepSignal(_kept.length));
        final start = e.eccentricStartMs ?? e.bottomMs;
        _debug('rep', f.tMs, {
          'rep': e.rep,
          'rom': _r(e.rom),
          'startMs': start,
          'endMs': e.atMs,
        });
        if (start != null) {
          repTimes.add((rep: e.rep, startMs: start, endMs: e.atMs));
        }
      }
      if (_view == null) continue;
      final cue = _evaluate(e);
      if (cue != null) out.add(LiveCueSignal(cue));
    }
    return out;
  }

  /// The set's own pattern: two consecutive reps of about the same range and
  /// duration say what a rep looks like in this set. From then on anything that
  /// doesn't resemble it is not a rep, and what came before the first matching
  /// rep (the walk back, the unrack) is forgotten: its measures would skew the
  /// medians the rules compare against. Every kept rep refines the reference.
  /// A set of one rep never locks: it is judged as before.
  bool _acceptRep(LiveRepEvent e) {
    final rom = e.rom;
    if (rom == null) return true;
    if (rom < _minRom) {
      _debug('repRefused', e.tMs, {'why': 'small', 'rom': _r(rom)});
      return false;
    }
    final start = e.eccentricStartMs ?? e.bottomMs ?? e.atMs;
    final rec = _RepRecord(
      rep: e.rep,
      rom: rom,
      durationMs: math.max(1, e.atMs - start),
    );
    if (_patternLocked) {
      final ratio = rom / _patternRom;
      if (ratio < _strayLow || ratio > _strayHigh) {
        _debug('repRefused', e.tMs, {
          'why': 'unlikeTheSet',
          'rom': _r(rom),
          'ratio': _r(ratio),
        });
        _tracker.calibrate(_patternRom);
        return false;
      }
      _kept.add(rec);
    } else {
      _kept.add(rec);
      if (_kept.length < 2 || !rec.resembles(_kept[_kept.length - 2])) {
        return true;
      }
      var first = _kept.length - 2;
      while (first > 0 && _kept[first].resembles(_kept[first - 1])) {
        first--;
      }
      final dropped = _kept.take(first).map((r) => r.rep).toSet();
      _kept.removeRange(0, first);
      measures.removeWhere((m) => dropped.contains(m.rep));
      repTimes.removeWhere((r) => dropped.contains(r.rep));
      _roms
        ..clear()
        ..addAll(_kept.take(_kept.length - 1).map((r) => r.rom));
      _patternLocked = true;
      _debug('setUnderWay', e.tMs, {'dropped': dropped.toList()});
    }
    _tracker.calibrate(_patternRom);
    return true;
  }

  /// Median range of motion of the kept reps.
  double get _patternRom {
    final sorted = _kept.map((r) => r.rom).toList()..sort();
    return sorted[sorted.length ~/ 2];
  }

  /// Torso lengths. 2026-12-19, 35 real sets: real reps 0.35-1.05; setup
  /// movements and lost wrists mostly below this.
  static const _minRom = 0.3;

  /// A rep outside this share of the pattern's range is not part of the set.
  static const _strayLow = 0.5;
  static const _strayHigh = 1.7;

  /// The athlete says where the set starts (the word "coach" while recording,
  /// or the end of the countdown): everything seen so far is setup. State is
  /// reset and the coach arms on the next frame, whatever the posture.
  void markStart() {
    _forgetSetup();
    _extractor.release();
    _waiting = true;
    _armNext = true;
    _armedAtMs = null;
    cues.clear();
  }

  /// Armed too early: before the set's reps are established, the athlete's
  /// size on screen changed a lot or they moved sideways, for ~1 s. Nobody
  /// does that mid-set: they are still walking to the bar.
  bool _stillSettingUp(LivePoseFeatures f) {
    final size = _extractor.recentSize, armedSize = _armedSize;
    if (_armedByAthlete ||
        _patternLocked ||
        size == null ||
        armedSize == null) {
      return false;
    }
    final ratio = size / armedSize;
    final x = f.centerX, armedX = _armedX;
    final moved =
        ratio < 0.65 ||
        ratio > 1.5 ||
        (x != null && armedX != null && (x - armedX).abs() > 1);
    if (!moved) {
      _movedSinceMs = null;
      return false;
    }
    if (f.tMs - (_movedSinceMs ??= f.tMs) < 1500) return false;
    _debug('armedTooEarly', f.tMs, {
      'sizeRatio': _r(ratio),
      'movedX': x == null || armedX == null ? null : _r(x - armedX),
      'repsDropped': _kept.length,
    });
    return true;
  }

  bool _armedByAthlete = false;
  double? _armedSize;
  double? _armedX;
  int? _movedSinceMs;

  /// Not watching: before the athlete is set, or again after arming too early.
  bool _waiting = true;

  /// Clears what was seen before this (re)start, so walking away after the set
  /// loses nothing. Cues already said are kept.
  void _forgetSetup() {
    _tracker = _newTracker(lift);
    _view = null;
    _active = const [];
    _probed = 0;
    _anklesSeen = 0;
    _widths.clear();
    _framingWarned = false;
    _roms.clear();
    _kept.clear();
    _patternLocked = false;
    _streak.clear();
    _lastFired.clear();
    _lastCueMs = null;
    _lastCueRep = 0;
    _concentricJudged.clear();
    _lastHeight = null;
    _rejected = 0;
    measures.clear();
    repTimes.clear();
  }

  /// Drops a height that jumped more than [_maxJump] torso lengths since the
  /// last kept one (a bar moves ≤ ~0.2 per 100 ms): one bad frame, like the
  /// far-side wrist guessed across the screen on prod bench tracks, can't make
  /// a rep. After 3 rejections in a row the new level is real: re-sync.
  double? _despike(double? h) {
    if (h == null) return null;
    final last = _lastHeight;
    if (last != null && (h - last).abs() > _maxJump && _rejected < 3) {
      _rejected++;
      return null;
    }
    _rejected = 0;
    return _lastHeight = h;
  }

  static const _maxJump = 0.6;
  double? _lastHeight;
  int _rejected = 0;

  /// In the start posture, and the body (torso midpoint) still, on every frame
  /// of the last [settleMs].
  bool _settled(LivePoseFeatures f) {
    final window = _window(f.tMs - settleMs, f.tMs).toList();
    if (window.isEmpty || f.tMs - window.first.tMs < settleMs - 150) {
      return false;
    }
    // Frames missing a joint are skipped (MoveNet drops some), but every
    // frame that shows the athlete must be in the posture.
    final xs = <double>[], ys = <double>[];
    for (final w in window) {
      final x = w.centerX, y = w.centerY;
      final posture = _inStartPosture(w);
      if (x == null || y == null || posture == null) continue;
      if (!posture) return false;
      xs.add(x);
      ys.add(y);
    }
    return xs.length >= 3 &&
        _std(xs) < stillTolerance &&
        _std(ys) < stillTolerance;
  }

  /// Bench: lying (torso ≥ 55° from vertical) with the wrists above the
  /// shoulders. Squat: standing tall (≤ 35°). Deadlift: any posture (stillness
  /// alone; the athlete may be standing or already set at the bar).
  /// Null = the joints needed to tell aren't seen in this frame.
  bool? _inStartPosture(LivePoseFeatures f) {
    final lean = f.values[LiveMetric.torsoLean];
    switch (lift) {
      case LiveLift.bench:
        final w = f.wristHeight, s = f.shoulderHeight;
        if (lean == null || w == null || s == null) return null;
        return lean >= 55 && w - s > 0.3;
      case LiveLift.squat:
        return lean == null ? null : lean <= 35;
      case LiveLift.deadlift:
        return true;
    }
  }

  static double _std(List<double> v) {
    final mean = v.reduce((a, b) => a + b) / v.length;
    var sum = 0.0;
    for (final x in v) {
      sum += (x - mean) * (x - mean);
    }
    return math.sqrt(sum / v.length);
  }

  void _probeView(LivePoseFeatures f, List<LiveCoachSignal> out) {
    _probed++;
    if (f.anklesSeen) _anklesSeen++;
    if (f.shoulderWidth case final w?) _widths.add(w);
    if (_probed < viewProbeFrames) return;
    if (lift != LiveLift.bench &&
        !_framingWarned &&
        _anklesSeen < _probed * 0.5) {
      _framingWarned = true;
      out.add(const LiveFramingSignal());
    }
    if (_widths.length < viewProbeFrames ~/ 2) return;
    final sorted = [..._widths]..sort();
    final median = sorted[sorted.length ~/ 2];
    final view = median < 0.35
        ? LiveDetectedView.side
        : median > 0.7
        ? LiveDetectedView.front
        : LiveDetectedView.oblique;
    _view = view;
    _debug('view', f.tMs, {
      'view': view.name,
      'shoulderWidth': _r(median),
      'anklesSeen': _r(_anklesSeen / _probed),
    });
    final wanted = view == LiveDetectedView.front
        ? LiveView.front
        : LiveView.side;
    _active = [
      for (final r in _rules)
        if (r.view == wanted) r,
    ];
    out.add(
      LiveViewSignal(
        detected: view,
        supported: _active.isNotEmpty,
        expected: supportedViews,
      ),
    );
  }

  LiveCueFired? _evaluate(LiveRepEvent e) {
    final phases = switch (e.type) {
      LiveRepEventType.bottom => const [LivePhase.eccentric, LivePhase.bottom],
      LiveRepEventType.midConcentric => const [LivePhase.concentric],
      // A rep with no mid-concentric event (deadlift's first pull) has its
      // concentric rules judged at the top.
      LiveRepEventType.top => const [LivePhase.top],
    };
    final candidates = <({LiveCueRule rule, double value, double excess})>[];
    for (final rule in _active) {
      final judgeHere =
          phases.contains(rule.phase) ||
          (e.type == LiveRepEventType.top &&
              rule.phase == LivePhase.concentric &&
              !_concentricJudged.contains(e.rep));
      if (!judgeHere) continue;
      final value = _measure(rule, e);
      if (value == null) continue;
      final faulted = rule.faults(value);
      measures.add(
        LiveRuleMeasure(
          ruleId: rule.id,
          rep: e.rep,
          value: value,
          faulted: faulted,
        ),
      );
      _streak[rule.id] = faulted ? (_streak[rule.id] ?? 0) + 1 : 0;
      if (rule.experimental) continue;
      if (!faulted) continue;
      final last = _lastFired[rule.id];
      // Until a full rep was seen, this may still be the setup (a squat down to
      // the bar), unless the athlete said they were set.
      final held = _kept.isEmpty && !_armedByAthlete
          ? 'noRepYet'
          : _streak[rule.id]! < rule.minReps
          ? 'minReps'
          : last != null && e.tMs - last < rule.cooldownMs
          ? 'cooldown'
          : null;
      if (held != null) {
        _debug('cueHeld', e.tMs, {
          'rule': rule.id,
          'rep': e.rep,
          'value': _r(value),
          'why': held,
        });
        continue;
      }
      final excess =
          (value - rule.threshold).abs() / math.max(rule.threshold.abs(), 1);
      candidates.add((rule: rule, value: value, excess: excess));
    }
    if (e.type == LiveRepEventType.midConcentric) _concentricJudged.add(e.rep);
    if (e.type == LiveRepEventType.top && e.rom != null) _roms.add(e.rom!);

    if (candidates.isEmpty) return null;
    if (_lastCueRep == e.rep) return null;
    final lastCue = _lastCueMs;
    if (lastCue != null && e.tMs - lastCue < minGapMs) return null;
    candidates.sort((a, b) {
      final p = b.rule.priority.compareTo(a.rule.priority);
      return p != 0 ? p : b.excess.compareTo(a.excess);
    });
    final pick = candidates.first;
    _lastFired[pick.rule.id] = e.tMs;
    _lastCueMs = e.tMs;
    _lastCueRep = e.rep;
    final cue = LiveCueFired(
      rule: pick.rule,
      tMs: e.tMs,
      rep: e.rep,
      measured: pick.value,
    );
    cues.add(cue);
    return cue;
  }

  final _concentricJudged = <int>{};

  double? _measure(LiveCueRule rule, LiveRepEvent e) {
    switch (rule.metric) {
      case LiveMetric.romRatio:
        // vs the median of the previous reps, not the best: one noisy or
        // setup "rep" mustn't make every real rep look short.
        final rom = e.rom;
        if (rom == null || _roms.length < 2) return null;
        final sorted = [..._roms]..sort();
        final median = sorted[sorted.length ~/ 2];
        return median <= 0 ? null : rom / median;
      case LiveMetric.earlyLeanGain:
        final bottom = e.bottomMs;
        if (bottom == null) return null;
        final window = _window(bottom, e.tMs);
        final leans = [for (final f in window) ?f.values[LiveMetric.torsoLean]];
        if (leans.length < 3) return null;
        // From the bottom to ~40 % of the way up (or the whole window when
        // judged at the top).
        final cut = e.type == LiveRepEventType.top
            ? (leans.length * 0.4).ceil()
            : leans.length;
        final early = leans.sublist(
          0,
          math.max(2, math.min(cut, leans.length)),
        );
        return early.last - early.first;
      default:
        final (from, to) = switch (rule.phase) {
          LivePhase.eccentric => (e.eccentricStartMs ?? e.atMs - 1500, e.atMs),
          LivePhase.bottom => (e.atMs - 300, e.tMs),
          LivePhase.concentric => (e.bottomMs ?? e.atMs, e.tMs),
          LivePhase.top => (e.atMs - 400, e.tMs),
        };
        final values = [
          for (final f in _window(from, to)) ?f.values[rule.metric],
        ];
        if (values.length < 2) return null;
        return rule.aggregate == LiveAggregate.min
            ? values.reduce(math.min)
            : values.reduce(math.max);
    }
  }

  Iterable<LivePoseFeatures> _window(int fromMs, int toMs) =>
      _buffer.where((f) => f.tMs >= fromMs && f.tMs <= toMs);
}

/// One finished rep, for the set's pattern.
class _RepRecord {
  const _RepRecord({
    required this.rep,
    required this.rom,
    required this.durationMs,
  });
  final int rep;
  final double rom;
  final int durationMs;

  /// About the same range (±30 %) and duration (half to double).
  bool resembles(_RepRecord other) {
    final r = rom / other.rom;
    final d = durationMs / other.durationMs;
    return r >= 0.7 && r <= 1 / 0.7 && d >= 0.5 && d <= 2;
  }
}
